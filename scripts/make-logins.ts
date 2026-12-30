// 로그인 계정을 만든다. 비밀번호와 해시는 파일에만 저장하고 화면에는 파일 위치만 출력한다.
//   pnpm logins:create --out <폴더> <ID> <ID> ...
import { spawnSync } from "node:child_process";
import { randomBytes, randomInt } from "node:crypto";
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { userEntry, userId } from "@/lib/login";

/** 옮겨 적을 때 헷갈리는 0과 o, 1과 i와 l은 뺐다. */
const letters = "abcdefghjkmnpqrstuvwxyz23456789";
/** 4자씩 5묶음. 글자마다 31가지라 약 99비트다. */
const password = () =>
  Array.from({ length: 5 }, () =>
    Array.from({ length: 4 }, () => letters[randomInt(letters.length)]).join(
      "",
    ),
  ).join("-");

/** 아직 없는 폴더면 실제로 있는 가장 가까운 상위 폴더에서 이어 붙인다. 링크는 원래 위치로 바꾼다. */
function realPath(target: string): string {
  if (existsSync(target)) return realpathSync(target);
  return path.join(realPath(path.dirname(target)), path.basename(target));
}
function repository(folder: string): string | null {
  if (existsSync(path.join(folder, ".git"))) return folder;
  const parent = path.dirname(folder);
  return parent === folder ? null : repository(parent);
}
/** git이 "제외됨"이라고 답한 경우와 저장소 밖만 허용한다. git을 실행하지 못해도 거절한다. */
function assertIgnored(file: string) {
  const root = repository(path.dirname(file));
  if (!root) return;
  const { status } = spawnSync("git", ["check-ignore", "-q", "--", file], {
    cwd: root,
  });
  if (status !== 0)
    throw new Error(
      `git에서 제외되지 않는 위치라 저장하지 않았습니다: ${file}\n.work/logins처럼 .gitignore에 있는 폴더를 고르세요.`,
    );
}

async function main() {
  const { values, positionals: ids } = parseArgs({
    options: { out: { type: "string" } },
    allowPositionals: true,
  });
  if (!values.out || !ids.length)
    throw new Error("사용법: pnpm logins:create --out <폴더> <ID> <ID> ...");
  const wrong = ids.filter((id) => !userId.test(id));
  if (wrong.length)
    throw new Error(
      `ID는 영문 소문자나 숫자로 시작하는 2~32자이고 소문자, 숫자, _, -만 씁니다: ${wrong.join(", ")}`,
    );
  if (new Set(ids).size !== ids.length) throw new Error("같은 ID가 있습니다.");

  const folder = realPath(path.resolve(values.out));
  const people = path.join(folder, "logins.txt");
  const env = path.join(folder, "logins.env");
  for (const file of [people, env]) {
    assertIgnored(file);
    if (existsSync(file))
      throw new Error(`이미 있는 파일은 덮어쓰지 않습니다: ${file}`);
  }

  const logins = ids.map((id) => ({ id, password: password() }));
  const entries = await Promise.all(
    logins.map((login) => userEntry(login.id, login.password)),
  );
  mkdirSync(folder, { recursive: true });
  const secure = { flag: "wx", mode: 0o600 };
  writeFileSync(
    people,
    logins.map((l) => `ID: ${l.id}\n비밀번호: ${l.password}\n`).join("\n"),
    secure,
  );
  writeFileSync(
    env,
    `LOGIN_USERS=${entries.join(",")}\nLOGIN_SECRET=${randomBytes(32).toString("base64url")}\n`,
    secure,
  );
  console.log(`사람에게 전할 ID와 비밀번호: ${people}\n서버 환경 변수: ${env}`);
}
main().catch((e: Error) => {
  console.error(e.message);
  process.exitCode = 1;
});
