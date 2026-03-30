/**
 * 사고/보험이력 통합 점수 (accident 만점)
 *
 * - 보험이력 비공개: 0점
 * - 보험 조회 실패/불명: 중립 이하의 점수로 처리하고 0점으로 단정하지 않음
 * - 공개 데이터가 있으면 보험금 규모를 신차가(옵션 포함 추정가 우선) 대비로 판단
 */
((ns) => {
  function calcUnavailableMonths(periods) {
    let total = 0;
    for (const period of periods || []) {
      const match = String(period).match(/(\d{6})~(\d{6})/);
      if (!match) continue;

      const startYear = parseInt(match[1].slice(0, 4), 10);
      const startMonth = parseInt(match[1].slice(4, 6), 10);
      const endYear = parseInt(match[2].slice(0, 4), 10);
      const endMonth = parseInt(match[2].slice(4, 6), 10);
      total += (endYear - startYear) * 12 + (endMonth - startMonth) + 1;
    }
    return total;
  }

  function getUnavailablePenalty(data) {
    const {
      hasUnavailablePeriod = false,
      unavailablePeriods = [],
    } = data || {};

    if (!hasUnavailablePeriod) return 0;

    const months = calcUnavailableMonths(unavailablePeriods);
    if (months <= 1) return 0;

    return Math.max(1, Math.floor(months / 12)) * 2;
  }

  ns.getUnavailablePeriodPenalty = getUnavailablePenalty;
  ns.getUnavailableMonths = calcUnavailableMonths;

  ns.scoreAccident = function scoreAccident(data, maxPoints) {
    const {
      insuranceStatus = data?.isInsurancePrivate ? 'private' : 'available',
      originPrice = 0,
      totalOriginPrice = 0,
      accidentAmounts = [],
      myDamageCount = 0,
      otherDamageCount = 0,
      hasUnavailablePeriod = false,
      unavailablePeriods = [],
    } = data || {};

    if (insuranceStatus === 'private') return 0;

    if (insuranceStatus === 'unknown') {
      let unknownScore = maxPoints * 0.55;
      if (hasUnavailablePeriod) {
        unknownScore = Math.max(0, unknownScore - 2);
      }
      return unknownScore;
    }

    let baseScore = maxPoints;
    const effectiveOriginPrice = totalOriginPrice || originPrice;

    if (accidentAmounts.length === 0 && myDamageCount === 0 && otherDamageCount === 0) {
      baseScore = maxPoints;
    } else if (accidentAmounts.length === 0) {
      baseScore = maxPoints * 0.65;
    } else if (effectiveOriginPrice > 0) {
      const originWon = effectiveOriginPrice * 10000;
      const maxSingleRatio = Math.max(...accidentAmounts) / originWon;

      if (maxSingleRatio <= 0.08) baseScore = maxPoints * 0.78;
      else if (maxSingleRatio <= 0.15) baseScore = maxPoints * 0.48;
      else baseScore = maxPoints * 0.12;
    } else {
      const maxSingle = Math.max(...accidentAmounts);
      if (maxSingle < 500000) baseScore = maxPoints * 0.85;
      else if (maxSingle < 2000000) baseScore = maxPoints * 0.6;
      else if (maxSingle < 5000000) baseScore = maxPoints * 0.35;
      else baseScore = maxPoints * 0.1;
    }

    if (accidentAmounts.length >= 4) baseScore = Math.max(0, baseScore - 5);
    else if (accidentAmounts.length >= 2) baseScore = Math.max(0, baseScore - 2);

    if (hasUnavailablePeriod) {
      const penalty = getUnavailablePenalty({
        accidentAmounts,
        myDamageCount,
        otherDamageCount,
        hasUnavailablePeriod,
        unavailablePeriods,
      });
      baseScore = Math.max(0, baseScore - penalty);
    }

    return Math.round(baseScore * 10) / 10;
  };
})(window.EncarScoring = window.EncarScoring || {});
