/* 직접 제작한 SVG라 이미지 최적화가 필요 없다. */
/* eslint-disable @next/next/no-img-element */
export function Hero() {
  return (
    <section className="relative isolate h-[560px] overflow-hidden bg-[#dff2f8] sm:h-[660px]">
      <img
        src="/jeju-sea.svg"
        alt="한라산과 성산일출봉 사이로 에메랄드빛 바다가 펼쳐지고, 앞쪽에 육각형 주상절리가 솟은 제주 해안"
        className="absolute inset-0 -z-10 size-full object-cover object-[72%_50%] sm:object-center"
        fetchPriority="high"
      />
      <div className="mx-auto max-w-6xl px-4 pt-10 sm:px-6 sm:pt-14">
        <h1 className="text-[2.1rem] leading-[1.25] font-extrabold tracking-[-0.045em] sm:text-[3.4rem] sm:leading-[1.18]">
          제주에서 보낼 며칠,
          <br />
          시간표까지 짜 드려요
        </h1>
        <p className="mt-4 max-w-md text-base font-medium text-[#24495a] sm:text-lg">
          날짜와 예산, 좋아하는 것을 알려 주세요. 이동 시간과 영업시간, 비용을
          맞춰 하루하루를 채웁니다.
        </p>
      </div>
    </section>
  );
}
