import { Embeddings } from "@langchain/core/embeddings";

// Mock 전용 의미 태그 사전. 실제 임베딩 모델의 품질을 대신하거나 흉내 내는 것이 아니다.
const concepts = [
  ["바다", "해변", "해수욕", "해안", "에메랄드"],
  ["오름", "일출", "등산", "전망", "분화구"],
  ["숲", "산책", "걷기", "올레", "휴양림"],
  ["폭포"],
  ["실내", "비 오는", "비오는", "우천", "비가"],
  ["가족", "아이", "어린이", "중학생", "청소년"],
  ["체험", "만들기", "직접"],
  ["카트", "레이싱"],
  ["요트", "잠수함", "서핑"],
  ["감귤", "목장", "승마", "말타기"],
  ["박물관", "역사", "유적", "전통", "문화"],
  ["미술", "예술", "전시", "미디어아트"],
  ["수족관", "아쿠아", "물고기", "상어"],
  ["고기국수", "국수"],
  ["흑돼지", "고기 구이", "근고기"],
  ["갈치", "생선", "고등어"],
  ["해산물", "전복", "해물", "물회"],
  ["해장", "아침"],
  ["맛집", "음식", "식당", "점심", "저녁"],
  ["카페", "커피", "녹차", "베이커리"],
  ["숙소", "호텔", "리조트", "게스트하우스", "숙박"],
  ["공항"],
  ["시장", "쇼핑", "기념품"],
  ["무료", "저비용", "저렴", "가성비"],
  ["사진", "노을", "포토"],
];

function normalize(vector: number[], weight: number) {
  const length = Math.hypot(...vector);
  return vector.map((v) => (length ? (v / length) * weight : 0));
}

export class MockEmbeddings extends Embeddings {
  constructor() {
    super({});
  }
  async embedDocuments(texts: string[]) {
    return texts.map((t) => this.vector(t));
  }
  async embedQuery(text: string) {
    return this.vector(text);
  }
  // 의미 태그 벡터 + 글자 2개 단위(bigram) 해시 벡터(장소 이름 검색용).
  private vector(text: string) {
    const meaning: number[] = concepts.map((words) => (words.some((w) => text.includes(w)) ? 1 : 0));
    const grams = new Array<number>(512).fill(0);
    for (const word of text.match(/[가-힣a-zA-Z0-9]+/g) ?? [])
      for (let i = 0; i < word.length - 1; i++)
        grams[(word.charCodeAt(i) * 31 + word.charCodeAt(i + 1)) % 512]++;
    return [...normalize(meaning, 0.85), ...normalize(grams, 0.53)];
  }
}
