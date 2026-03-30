/**
 * 가격 점수 (price 만점)
 *
 * - 시세 표본 3대 이상 확보 시: 동급 매물 중앙값 대비
 * - 시세 부족 시: 신차가 대비 감가율
 * - 옵션가를 확인한 경우 totalOriginPrice를 우선 사용
 */
((ns) => {
  function ratioToScore(priceRatio, maxPoints) {
    if (priceRatio <= 0.9) return maxPoints;
    if (priceRatio <= 0.97) return maxPoints * 0.95;
    if (priceRatio <= 1.03) return maxPoints * 0.88;
    if (priceRatio <= 1.08) return maxPoints * 0.8;
    if (priceRatio <= 1.15) return maxPoints * 0.7;
    if (priceRatio <= 1.25) return maxPoints * 0.55;
    if (priceRatio <= 1.35) return maxPoints * 0.4;
    return maxPoints * 0.25;
  }

  function getRetentionReference(originPrice, year) {
    if (!(originPrice > 0) || !(year > 0)) return null;

    const currentYear = new Date().getFullYear();
    const carAge = Math.max(1, currentYear - (2000 + year));
    const retention = [1.0, 0.85, 0.75, 0.66, 0.58, 0.52, 0.46, 0.41, 0.37, 0.33, 0.3];
    return originPrice * retention[Math.min(carAge, 10)];
  }

  function getPriceTier(priceRatio) {
    if (!(priceRatio > 0)) {
      return {
        label: '판단 보류',
        tone: 'neutral',
      };
    }

    if (priceRatio <= 0.9) return { label: '메리트 큼', tone: 'good' };
    if (priceRatio <= 0.97) return { label: '메리트 있음', tone: 'good' };
    if (priceRatio <= 1.03) return { label: '적정', tone: 'neutral' };
    if (priceRatio <= 1.08) return { label: '살짝 높은 편', tone: 'warm' };
    if (priceRatio <= 1.15) return { label: '높은 편', tone: 'warn' };
    if (priceRatio <= 1.25) return { label: '꽤 비쌈', tone: 'warn' };
    return { label: '비쌈', tone: 'bad' };
  }

  function getPriceScoreContext(data) {
    const {
      price = 0,
      year = 0,
      originPrice = 0,
      totalOriginPrice = 0,
      marketPriceData = null,
    } = data || {};

    const sampleCount = marketPriceData?.sampleCount || marketPriceData?.count || 0;
    const marketReference = marketPriceData?.median > 0 && sampleCount >= 3
      ? marketPriceData.median
      : 0;
    const originReference = getRetentionReference(totalOriginPrice || originPrice, year);

    let mode = 'unknown';
    let referencePrice = 0;
    let referenceLabel = '';

    if (marketReference > 0) {
      mode = 'market';
      referencePrice = marketReference;
      referenceLabel = '동급 시세 중앙값';
    } else if (originReference > 0) {
      mode = 'origin';
      referencePrice = originReference;
      referenceLabel = '연식 반영 총 출고가 추정';
    }

    const priceRatio = price > 0 && referencePrice > 0 ? price / referencePrice : 0;
    const pricePercent = priceRatio > 0 ? Math.round(priceRatio * 100) : 0;
    const tier = getPriceTier(priceRatio);

    return {
      mode,
      referencePrice,
      referenceLabel,
      sampleCount,
      priceRatio,
      pricePercent,
      tier,
      recommendedPrice: referencePrice > 0 ? Math.round(referencePrice * 0.97) : 0,
      upperFairPrice: referencePrice > 0 ? Math.round(referencePrice * 1.08) : 0,
      diff: price > 0 && referencePrice > 0 ? price - referencePrice : 0,
    };
  }

  ns.getPriceScoreContext = getPriceScoreContext;

  ns.scorePrice = function scorePrice(data, maxPoints, config = {}) {
    const { price = 0 } = data || {};

    if (config.priceMode === 'absolute') {
      if (!price) return maxPoints * 0.5;
      if (price <= 1000) return maxPoints;
      if (price <= 1500) return maxPoints * 0.9;
      if (price <= 2000) return maxPoints * 0.8;
      if (price <= 2500) return maxPoints * 0.7;
      if (price <= 3000) return maxPoints * 0.6;
      if (price <= 4000) return maxPoints * 0.45;
      if (price <= 5000) return maxPoints * 0.3;
      if (price <= 7000) return maxPoints * 0.2;
      return maxPoints * 0.1;
    }

    if (!price) return maxPoints * 0.5;

    const context = getPriceScoreContext(data);
    if (context.referencePrice > 0) {
      return ratioToScore(context.priceRatio, maxPoints);
    }

    return maxPoints * 0.5;
  };
})(window.EncarScoring = window.EncarScoring || {});
