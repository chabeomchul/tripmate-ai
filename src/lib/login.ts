import {
  createHmac,
  randomBytes,
  scrypt,
  timingSafeEqual,
  type ScryptOptions,
} from "node:crypto";
import type { NextRequest } from "next/server";

export const loginCookie = "tripmate_login";
export const loginSeconds = 30 * 24 * 60 * 60;
export const userId = /^[a-z0-9][a-z0-9_-]{1,31}$/;
const saltBytes = 16;
const hashBytes = 32;
const secretLength = 32;

type User = { id: string; salt: Buffer; hash: Buffer };
/**
 * off: 두 변수가 모두 비어 로그인 없이 쓴다.
 * broken: 하나만 있거나 형식이 틀렸다. 열어 두지 않고 화면과 API를 모두 막는다.
 */
export type LoginSettings =
  | { state: "off" }
  | { state: "broken" }
  | { state: "on"; users: Map<string, User>; secret: string };

/** 길이가 맞고 다시 적어도 같은 값인 base64url만 받는다. */
function decode(text: string, bytes: number) {
  const value = Buffer.from(text, "base64url");
  return value.length === bytes && value.toString("base64url") === text
    ? value
    : null;
}
/** 계정마다 id:salt:hash, 계정 사이는 쉼표. 하나라도 틀리면 null */
function parseUsers(text: string) {
  const users = new Map<string, User>();
  for (const entry of text.split(",")) {
    const [id, saltText = "", hashText = "", ...rest] = entry.split(":");
    const salt = decode(saltText, saltBytes);
    const hash = decode(hashText, hashBytes);
    if (!userId.test(id) || !salt || !hash || rest.length || users.has(id))
      return null;
    users.set(id, { id, salt, hash });
  }
  return users;
}
export function loginSettings(): LoginSettings {
  const list = process.env.LOGIN_USERS?.trim();
  const secret = process.env.LOGIN_SECRET?.trim();
  if (!list && !secret) return { state: "off" };
  const users = list ? parseUsers(list) : null;
  return users && secret && secret.length >= secretLength
    ? { state: "on", users, secret }
    : { state: "broken" };
}
/** 값은 담지 않고 확인할 변수 이름만 알린다. */
export const brokenMessage =
  "로그인 설정이 올바르지 않습니다. 서버의 LOGIN_USERS와 LOGIN_SECRET을 확인하세요.";
export const requiredMessage = "로그인이 필요합니다.";

const cost: ScryptOptions = { N: 16384, r: 8, p: 1 };
const derive = (password: string, salt: Buffer) =>
  new Promise<Buffer>((done, fail) =>
    scrypt(password, salt, hashBytes, cost, (e, key) =>
      e ? fail(e) : done(key),
    ),
  );
/** LOGIN_USERS에 넣을 계정 하나 */
export async function userEntry(id: string, password: string) {
  const salt = randomBytes(saltBytes);
  const hash = await derive(password, salt);
  return [id, salt.toString("base64url"), hash.toString("base64url")].join(":");
}
const nobody = { salt: randomBytes(saltBytes), hash: randomBytes(hashBytes) };
/** 없는 ID도 같은 계산을 하므로 걸린 시간으로 ID가 있는지 알 수 없다. */
export async function checkPassword(
  users: Map<string, User>,
  id: string,
  password: string,
) {
  const user = users.get(id);
  const { salt, hash } = user ?? nobody;
  const same = timingSafeEqual(await derive(password, salt), hash);
  return same && !!user;
}

/** 비밀번호의 salt와 해시도 서명에 넣어, 비밀번호가 바뀌면 이전 쿠키가 무효가 된다. */
const sign = (secret: string, user: User, expires: string) =>
  createHmac("sha256", secret)
    .update(
      [
        "tripmate-login-v1",
        user.id,
        expires,
        user.salt.toString("base64url"),
        user.hash.toString("base64url"),
      ].join("\n"),
    )
    .digest();
type On = Extract<LoginSettings, { state: "on" }>;
/** 쿠키 값: ID.만료 시각(초).서명 */
export function issueLogin({ users, secret }: On, id: string) {
  const expires = String(Math.floor(Date.now() / 1000) + loginSeconds);
  const signature = sign(secret, users.get(id)!, expires);
  return [id, expires, signature.toString("base64url")].join(".");
}
/** 로그인한 ID. 서명, 만료, 지금 목록에 있는 계정인지 확인하고 하나라도 틀리면 null */
export function loginUser({ users, secret }: On, req: NextRequest) {
  const parts = req.cookies.get(loginCookie)?.value.split(".") ?? [];
  const [id, expires, signatureText] = parts;
  const user = users.get(id);
  if (parts.length !== 3 || !user || !/^\d{1,12}$/.test(expires)) return null;
  const signature = decode(signatureText, 32);
  return signature &&
    timingSafeEqual(signature, sign(secret, user, expires)) &&
    Number(expires) > Date.now() / 1000
    ? id
    : null;
}

const spacePrefix = "login:";
/**
 * 로그인한 사람의 일정 공간. ID로만 정해 비밀번호나 LOGIN_SECRET을 바꿔도 그대로다.
 * 누구나 만들 수 있는 값이므로 쿠키에서 받으면 안 된다.
 */
export const loginSpace = (id: string) => spacePrefix + id;
export const isLoginSpace = (id: string) =>
  id.startsWith(spacePrefix) && userId.test(id.slice(spacePrefix.length));
