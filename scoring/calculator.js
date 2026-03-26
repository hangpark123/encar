/**
 * 종합 점수 계산 오케스트레이터
 * 개별 채점 모듈(accident, mileage, price, inspection, rental, owner)을
 * EncarScoring 네임스페이스에서 참조하여 종합 점수를 산출합니다.
 */
((ns) => {
  ns.calculateScore = function (carData, weights = DEFAULT_WEIGHTS, config = {}) {
    const scores = {
      accident:     ns.scoreAccident(carData, weights.accident),
      mileage:      ns.scoreMileage(carData, weights.mileage),
      price:        ns.scorePrice(carData, weights.price, config),
      inspection:   ns.scoreInspection(carData, weights.inspection),
      rental:       ns.scoreRental(carData, weights.rental),
      ownerChanges: ns.scoreOwnerHistory(carData, weights.ownerChanges ?? 0)
    };

    let totalScore = Math.round(
      scores.accident + scores.mileage + scores.price +
      scores.inspection + scores.rental + scores.ownerChanges
    );

    // 보험이력 또는 성능점검 비공개 시 40점 감점
    let penalty = 0;
    if (carData.isInsurancePrivate || carData.isInspectionPrivate) {
      penalty = 40;
      totalScore -= penalty;
    }

    return {
      total: Math.min(100, Math.max(0, totalScore)),
      breakdown: scores,
      penalty: penalty,
      grade: ns.getGrade(totalScore)
    };
  };

  ns.DEFAULT_WEIGHTS = DEFAULT_WEIGHTS;
})(window.EncarScoring = window.EncarScoring || {});
