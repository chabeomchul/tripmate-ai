const digitsOf = (text: string) => text.replace(/\D/g, "").replace(/^0+/, "");

/** 쉼표를 다시 찍은 뒤에도 커서 앞의 숫자 개수가 같은 자리로 커서를 돌려놓는다. */
export function editMoney(input: string, caret: number) {
  const digits = digitsOf(input).slice(0, 10);
  const text = digits ? Number(digits).toLocaleString("ko-KR") : "";
  let left = Math.min(digitsOf(input.slice(0, caret)).length, digits.length);
  let position = 0;
  while (left > 0) if (/\d/.test(text[position++])) left--;
  return { value: Number(digits), text, caret: position };
}
