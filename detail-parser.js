/**
 * 엔카 차량 상세 데이터 파서
 *
 * 실제 엔카 API 응답 구조 (2026-03 기준):
 *
 * vehicle API:
 *   category: { manufacturerName, modelName, gradeName, formYear, yearMonth, originPrice, warranty }
 *   advertisement: { price, status, diagnosisCar }
 *   spec: { mileage, fuelName, transmissionName }
 *   contact: { userId, userType }
 *   condition: { accident: { recordView, resumeView }, inspection: { formats } }
 *
 * record API:
 *   openData, myAccidentCnt, myAccidentCost, otherAccidentCnt, otherAccidentCost
 *   ownerChangeCnt, accidents[]: { type, date, insuranceBenefit, partCost, laborCost, paintingCost }
 *   carInfoUse1s[], notJoinDate1~5, ownerChanges[]
 *
 * inspection API:
 *   formats: ["TABLE"|"IMAGE"], master: { accdient, simpleRepair, detail: { usageChangeTypes } }
 *   outers[]: { type: {code,title}, statusTypes: [{code,title}], attributes: ["RANK_ONE"|"RANK_TWO"|...] }
 *   inners[]: nested tree (기관/기능 점검)
 */

((ns) => {
  const API_BASE = 'https://api.encar.com';

  async function fetchJson(url) {
    try {
      const res = await fetch(url);
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  }

  function getDefaultDetailData() {
    return {
      id: '', manufacturer: '', model: '', badge: '', badgeDetail: '',
      year: 0, month: 0, mileage: 0, price: 0,
      fuelType: '', transmission: '', vehicleNo: '',
      sellerId: '', sellerName: '', registeredDate: '',
      originPrice: 0,
      // 보험이력
      isInsurancePrivate: false,
      accidentAmounts: [],
      hasUnavailablePeriod: false,
      unavailablePeriods: [],
      insuranceCount: 0,
      myDamageCount: 0, myDamageAmount: 0,
      otherDamageCount: 0, otherDamageAmount: 0,
      // 성능점검
      isInspectionPrivate: false,
      hasInspection: false,
      hasReplacement: false, hasWelding: false, hasCorrosion: false,
      hasDiagnosis: false,
      diagFrameReplacement: false, diagPanelReplacement: false,
      diagnosisTier: 'BASIC',
      rankCounts: null,
      inspectionExchangeCount: 0, inspectionSheetMetalCount: 0,
      // 렌트/소유
      hasRentalHistory: false, hasUsageChange: false,
      ownerChangeCount: 0,
      // 시세
      marketPriceData: null,
      // 딜러
      dealerName: '', dealerSalesCount: 0,
      // 보증
      warrantyExpired: false,
      warrantyBodyMonth: 0, warrantyBodyMileage: 0,
      firstRegistrationDate: '',
    };
  }

  // ─── 차량 기본정보 파싱 ───
  function parseVehicle(data) {
    if (!data) return {};

    const cat = data.category || {};
    const adv = data.advertisement || {};
    const spec = data.spec || {};
    const contact = data.contact || {};
    const cond = data.condition || {};
    const warranty = cat.warranty || {};

    const ym = cat.yearMonth || '';
    let year = 0, month = 0;
    if (cat.formYear) {
      year = parseInt(cat.formYear, 10) - 2000;
    } else if (ym.length >= 4) {
      year = parseInt(ym.slice(0, 4), 10) - 2000;
    }
    if (ym.length >= 6) {
      month = parseInt(ym.slice(4, 6), 10);
    }

    // 엔카진단 여부
    const hasDiagnosis = !!(adv.diagnosisCar);

    return {
      manufacturer: cat.manufacturerName || '',
      model: cat.modelName || cat.modelGroupName || '',
      badge: cat.gradeName || '',
      badgeDetail: cat.gradeDetailName || '',
      year, month,
      mileage: spec.mileage || 0,
      price: adv.price || 0,
      fuelType: spec.fuelName || '',
      transmission: spec.transmissionName || '',
      vehicleNo: data.vehicleNo || '',
      sellerId: contact.userId || '',
      sellerName: '',
      originPrice: cat.originPrice || 0,
      hasDiagnosis,
      // 보증 정보
      warrantyBodyMonth: warranty.bodyMonth || 0,
      warrantyBodyMileage: warranty.bodyMileage || 0,
    };
  }

  // ─── 보험이력 파싱 ───
  function parseRecord(data) {
    const result = {
      isInsurancePrivate: false,
      accidentAmounts: [],
      hasUnavailablePeriod: false,
      unavailablePeriods: [],
      insuranceCount: 0,
      myDamageCount: 0, myDamageAmount: 0,
      otherDamageCount: 0, otherDamageAmount: 0,
      hasRentalHistory: false, hasUsageChange: false,
      ownerChangeCount: 0,
      firstRegistrationDate: '',
    };

    if (!data) {
      result.isInsurancePrivate = true;
      return result;
    }

    if (data.openData === false) {
      result.isInsurancePrivate = true;
      return result;
    }

    // 최초등록일
    result.firstRegistrationDate = data.firstDate || '';

    // 사고 건수/금액 (요약)
    result.myDamageCount = data.myAccidentCnt || 0;
    result.myDamageAmount = data.myAccidentCost || 0;
    result.otherDamageCount = data.otherAccidentCnt || 0;
    result.otherDamageAmount = data.otherAccidentCost || 0;
    result.insuranceCount = result.myDamageCount + result.otherDamageCount;

    // 개별 사고 금액 (accidents 배열)
    const accidents = data.accidents || [];
    for (const acc of accidents) {
      const amount = acc.insuranceBenefit || 0;
      if (amount > 0) {
        result.accidentAmounts.push(amount);
      }
    }

    // accidents 배열이 비어있지만 myAccidentCost가 있는 경우 보정
    if (result.accidentAmounts.length === 0 && result.myDamageAmount > 0) {
      const cnt = result.myDamageCount || 1;
      const per = Math.round(result.myDamageAmount / cnt);
      for (let i = 0; i < cnt; i++) result.accidentAmounts.push(per);
    }

    // 소유주 변경
    result.ownerChangeCount = data.ownerChangeCnt || 0;

    // 보험 미가입 기간
    const periods = [];
    for (let i = 1; i <= 5; i++) {
      const val = data[`notJoinDate${i}`];
      if (val) periods.push(val);
    }
    if (periods.length > 0) {
      result.hasUnavailablePeriod = true;
      result.unavailablePeriods = periods;
    }

    // 용도변경 / 렌트 이력
    // carInfoUse1s: "1"=자가용(비사업용), "2"=관용, "3"=사업용(영업용/렌트)
    const useHistory = data.carInfoUse1s || [];
    if (useHistory.some(u => u === '3')) {
      result.hasRentalHistory = true;
    }
    if (useHistory.length > 1) {
      const unique = new Set(useHistory);
      if (unique.size > 1) result.hasUsageChange = true;
    }

    return result;
  }

  // ─── 성능점검 파싱 ───
  function parseInspection(data) {
    const result = {
      isInspectionPrivate: false,
      hasInspection: false,
      hasReplacement: false, hasWelding: false, hasCorrosion: false,
      rankCounts: null,
      inspectionExchangeCount: 0, inspectionSheetMetalCount: 0,
    };

    if (!data) return result;

    const formats = data.formats || [];
    const master = data.master;

    if (!master && formats.length === 0) return result;

    result.hasInspection = true;

    // 렌트이력 (성능점검 기록에서도 확인)
    let rentalFromInspection = false;
    if (master?.detail?.usageChangeTypes?.length > 0) {
      const types = master.detail.usageChangeTypes;
      if (types.some(t => t.code === '1' || t.title === '렌트')) {
        rentalFromInspection = true;
      }
    }

    const counts = {
      B:   { X: 0, W: 0, C: 0 },
      A:   { X: 0, W: 0, C: 0 },
      TWO: { X: 0, W: 0, C: 0 },
      ONE: { X: 0, W: 0, C: 0 },
    };

    // ── TABLE 포맷: outers 배열 파싱 ──
    // outers[]: { type: {code, title}, statusTypes: [{code, title}], attributes: ["RANK_ONE"|...] }
    const outers = data.outers || [];
    for (const item of outers) {
      const attrs = item.attributes || [];
      const statuses = item.statusTypes || [];

      // 랭크 결정
      let rank = 'ONE'; // 기본값
      if (attrs.includes('RANK_B'))   rank = 'B';
      else if (attrs.includes('RANK_A'))   rank = 'A';
      else if (attrs.includes('RANK_TWO')) rank = 'TWO';
      else if (attrs.includes('RANK_ONE')) rank = 'ONE';

      for (const st of statuses) {
        const code = (st.code || '').toUpperCase();
        if (code === 'X') {
          counts[rank].X++;
          result.hasReplacement = true;
          result.inspectionExchangeCount++;
        } else if (code === 'W') {
          counts[rank].W++;
          result.hasWelding = true;
          result.inspectionSheetMetalCount++;
        } else if (code === 'C') {
          counts[rank].C++;
          result.hasCorrosion = true;
        } else if (code === 'T') {
          // T = 요철(흠집) - 경미하므로 부식과 동일 감점
          counts[rank].C++;
        }
      }
    }

    // ── IMAGE 포맷: master 요약 정보만 사용 ──
    if (formats.includes('IMAGE') && outers.length === 0) {
      if (master) {
        result.hasReplacement = !!(master.accdient || master.accident);
      }
    }

    const hasAnyCounts = Object.values(counts).some(r => r.X + r.W + r.C > 0);
    if (hasAnyCounts) {
      result.rankCounts = counts;
    }

    // 렌트 정보 반환용으로 저장
    result._rentalFromInspection = rentalFromInspection;

    return result;
  }

  // ─── 엔카진단 파싱 ───
  function parseDiagnosis(data) {
    const result = {
      hasDiagnosis: false,
      diagFrameReplacement: false,
      diagPanelReplacement: false,
      diagnosisTier: 'BASIC',
    };

    if (!data || data.error) return result;

    // 진단 결과가 있는지 확인
    const diag = data.diagnosis || data.result || data;
    if (!diag.tier && !diag.grade && !diag.diagnosisType && !diag.frameItems) return result;

    result.hasDiagnosis = true;
    result.diagnosisTier = diag.tier || diag.grade || diag.diagnosisType || 'BASIC';

    const frameItems = diag.frameItems || diag.skeletonItems || [];
    result.diagFrameReplacement = frameItems.some(item =>
      ['EXCHANGE', 'REPLACED', 'X'].includes((item.state || '').toUpperCase())
    );

    const panelItems = diag.panelItems || diag.outerPanelItems || [];
    result.diagPanelReplacement = panelItems.some(item =>
      ['EXCHANGE', 'REPLACED', 'X'].includes((item.state || '').toUpperCase())
    );

    return result;
  }

  // ─── 보증 만료 계산 ───
  function calcWarrantyExpired(firstDate, warrantyMonths, mileage, warrantyMileage) {
    if (!firstDate || !warrantyMonths) return true; // 정보 없으면 만료로 간주

    const first = new Date(firstDate);
    if (isNaN(first.getTime())) return true;

    const now = new Date();
    const expiryDate = new Date(first);
    expiryDate.setMonth(expiryDate.getMonth() + warrantyMonths);

    const dateExpired = now > expiryDate;
    const mileageExpired = warrantyMileage > 0 && mileage > warrantyMileage;

    return dateExpired || mileageExpired;
  }

  // ─── 동급매물 시세 조회 ───
  async function fetchMarketPrices(vehicleData) {
    if (!vehicleData || !vehicleData.manufacturer || !vehicleData.model) return null;

    const { manufacturer, model, year } = vehicleData;
    const fullYear = year > 0 ? 2000 + year : 0;

    let query = `(And.Hidden.N._.CarType.A.`;
    query += `Manufacturer.${encodeURIComponent(manufacturer)}.`;
    query += `ModelGroup.${encodeURIComponent(model)}.`;
    if (fullYear > 0) {
      query += `FormYear.${fullYear - 1}_.FormYear.${fullYear + 1}.`;
    }
    query += ')';

    const url = `${API_BASE}/search/car/list/general?count=true&q=${query}&sr=|PriceAsc|0|40`;
    const data = await fetchJson(url);

    if (!data || !data.SearchResults || data.SearchResults.length < 2) return null;

    const prices = data.SearchResults
      .map(r => r.Price || 0)
      .filter(p => p > 0)
      .sort((a, b) => a - b);

    if (prices.length < 2) return null;

    const mid = Math.floor(prices.length / 2);
    const median = prices.length % 2 === 0 ? (prices[mid - 1] + prices[mid]) / 2 : prices[mid];

    return {
      median,
      count: prices.length,
      min: prices[0],
      max: prices[prices.length - 1],
      p25: prices[Math.floor(prices.length * 0.25)],
      p75: prices[Math.floor(prices.length * 0.75)],
    };
  }

  // ─── 메인: 차량 데이터 조회 ───
  ns.fetchDetailData = async function (carId) {
    const result = getDefaultDetailData();
    result.id = carId;

    // 1) 기본 정보
    const vehicleRaw = await fetchJson(`${API_BASE}/v1/readside/vehicle/${carId}`);
    if (!vehicleRaw) return result;

    const vehicle = parseVehicle(vehicleRaw);
    Object.assign(result, vehicle);

    // 2) 보험이력
    let recordUrl = `${API_BASE}/v1/readside/record/vehicle/${carId}/open`;
    if (result.vehicleNo) recordUrl += `?vehicleNo=${result.vehicleNo}`;
    const recordData = await fetchJson(recordUrl);
    const record = parseRecord(recordData);
    Object.assign(result, record);

    // 3) 성능점검
    const inspData = await fetchJson(`${API_BASE}/v1/readside/inspection/vehicle/${carId}`);
    const inspection = parseInspection(inspData);

    // 성능점검 결과 합치기 (렌트이력은 OR 조건)
    result.hasInspection = inspection.hasInspection;
    result.hasReplacement = inspection.hasReplacement;
    result.hasWelding = inspection.hasWelding;
    result.hasCorrosion = inspection.hasCorrosion;
    result.rankCounts = inspection.rankCounts;
    result.inspectionExchangeCount = inspection.inspectionExchangeCount;
    result.inspectionSheetMetalCount = inspection.inspectionSheetMetalCount;

    // 렌트이력: 보험이력 OR 성능점검 둘 중 하나라도 있으면
    if (inspection._rentalFromInspection) {
      result.hasRentalHistory = true;
    }

    // 4) 엔카진단 (vehicle에서 diagnosisCar=true인 경우만 조회)
    if (result.hasDiagnosis) {
      const diagData = await fetchJson(`${API_BASE}/v1/readside/diagnosis/vehicle/${carId}`);
      const diagnosis = parseDiagnosis(diagData);
      Object.assign(result, diagnosis);
    }

    // 5) 보증 만료 계산
    result.warrantyExpired = calcWarrantyExpired(
      result.firstRegistrationDate,
      result.warrantyBodyMonth,
      result.mileage,
      result.warrantyBodyMileage
    );

    // 6) 동급매물 시세
    result.marketPriceData = await fetchMarketPrices(result);

    console.log(`[엔카점수] carId=${carId} 데이터:`, {
      price: result.price, originPrice: result.originPrice,
      accidents: result.accidentAmounts.length, myDamage: result.myDamageAmount,
      ownerChanges: result.ownerChangeCount, rental: result.hasRentalHistory,
      inspection: result.hasInspection, exchange: result.inspectionExchangeCount,
      warranty: result.warrantyExpired ? '만료' : '유효',
    });

    return result;
  };

  // 하위 호환
  ns.fetchCarData = ns.fetchDetailData;

})(window.EncarScoring = window.EncarScoring || {});
