/**
 * NDJSON(한 줄에 JSON 하나) 응답을 읽는다.
 * 네트워크 조각은 줄이나 한글 바이트 중간에서도 끊기므로
 * TextDecoder의 stream 옵션과 버퍼로 온전한 줄만 골라 해석한다.
 */
export async function readNdjson(
  body: ReadableStream<Uint8Array>,
  onEvent: (event: unknown) => void,
) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const flush = (line: string) => {
    if (line.trim()) onEvent(JSON.parse(line));
  };
  for (;;) {
    const { done, value } = await reader.read();
    buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    lines.forEach(flush);
    if (done) break;
  }
  flush(buffer);
}
