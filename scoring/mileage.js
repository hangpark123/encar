/**
 * 주행거리 점수 (mileage 만점)
 *
 * 기준:
 * - 연식 대비 예상 주행거리(연 1.5만km)를 기준으로 과다/과소주행을 함께 반영
 * - 절대 누적 주행거리 12만km 이상은 추가 감점
 */
((ns) => {
  function getMileageMetrics(data) {
    const { mileage = 0, year = 0, month = 0 } = data || {};
    if (!year || !mileage) {
      return {
        mileage,
        ageMonths: 0,
        ageYears: 0,
        expectedMileage: 0,
        avgAnnualKm: 0,
        ratio: 0,
      };
    }

    const now = new Date();
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth() + 1;
    const fullYear = 2000 + year;
    const ageMonths = month > 0
      ? Math.max(1, (currentYear - fullYear) * 12 + (currentMonth - month))
      : Math.max(6, (currentYear - fullYear) * 12);

    const ageYears = ageMonths / 12;
    const expectedMileage = Math.max(8000, ageYears * 15000);
    const avgAnnualKm = mileage / ageYears;
    const ratio = expectedMileage > 0 ? mileage / expectedMileage : 0;

    return {
      mileage,
      ageMonths,
      ageYears,
      expectedMileage,
      avgAnnualKm,
      ratio,
    };
  }

  ns.getMileageMetrics = getMileageMetrics;

  ns.scoreMileage = function scoreMileage(data, maxPoints) {
    const metrics = getMileageMetrics(data);
    if (!metrics.ageMonths || !metrics.mileage) return maxPoints * 0.6;

    let deduction = 0;

    if (metrics.ratio <= 0.45) deduction += 2.5;
    else if (metrics.ratio <= 0.65) deduction += 1.2;
    else if (metrics.ratio <= 1.15) deduction += 0;
    else if (metrics.ratio <= 1.35) deduction += 1.2;
    else if (metrics.ratio <= 1.6) deduction += 2.5;
    else if (metrics.ratio <= 1.9) deduction += 4.2;
    else if (metrics.ratio <= 2.3) deduction += 6.2;
    else deduction += 8.3;

    if (metrics.mileage >= 120000) deduction += 0.8;
    if (metrics.mileage >= 160000) deduction += 1.4;
    if (metrics.mileage >= 200000) deduction += 2.0;
    if (metrics.mileage >= 250000) deduction += 2.0;

    return Math.max(0, Math.round((maxPoints - deduction) * 10) / 10);
  };
})(window.EncarScoring = window.EncarScoring || {});
