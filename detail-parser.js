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
  const OPTION_KEY_PATTERN = /(option|옵션|pack|package|pkg|convenience|comfort|safety|multimedia|audio|seat|wheel|sunroof|hud|assist|navigation|navi|camera)/i;
  const OPTION_NAME_KEYS = [
    'name', 'title', 'label', 'displayName', 'itemName', 'optionName',
    'productName', 'description', 'text', 'value'
  ];
  const OPTION_PRICE_KEYS = [
    'price', 'amount', 'optionPrice', 'salePrice', 'additionalPrice',
    'extraPrice', 'originPrice', 'displayPrice'
  ];

  async function fetchJson(url) {
    try {
      const res = await fetch(url);
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  }

  function toNumber(value) {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string') {
      const parsed = Number(value.replace(/[^\d.-]/g, ''));
      return Number.isFinite(parsed) ? parsed : 0;
    }
    return 0;
  }

  function normalizeWanPrice(value) {
    const amount = toNumber(value);
    if (!amount) return 0;
    return amount >= 100000 ? Math.round(amount / 10000) : Math.round(amount);
  }

  function cleanText(value) {
    if (typeof value !== 'string') return '';
    return value.replace(/\s+/g, ' ').trim();
  }

  function normalizeFlag(value) {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return value !== 0;
    if (typeof value === 'string') {
      const upper = value.trim().toUpperCase();
      if (['Y', 'YES', 'TRUE', 'OPEN', '1'].includes(upper)) return true;
      if (['N', 'NO', 'FALSE', 'CLOSE', '0'].includes(upper)) return false;
    }
    return null;
  }

  function pickFirstText(...values) {
    for (const value of values) {
      const text = cleanText(value);
      if (text) return text;
    }
    return '';
  }

  function dedupeOptions(options) {
    const seen = new Set();
    const deduped = [];

    for (const option of options) {
      const name = cleanText(option?.name);
      if (!name) continue;

      const key = name.toLowerCase();
      if (seen.has(key)) continue;

      seen.add(key);
      deduped.push({
        name,
        price: normalizeWanPrice(option.price),
        source: option.source || '',
      });
    }

    deduped.sort((a, b) => {
      if ((b.price || 0) !== (a.price || 0)) return (b.price || 0) - (a.price || 0);
      return a.name.localeCompare(b.name, 'ko');
    });

    return deduped;
  }

  function isExplicitlySelected(obj) {
    const truthyKeys = ['selected', 'checked', 'included', 'applied', 'enabled', 'exposed'];
    const flagKeys = ['useYn', 'yn', 'isApplied', 'isSelected', 'displayYn'];

    for (const key of truthyKeys) {
      if (key in obj) return !!obj[key];
    }

    for (const key of flagKeys) {
      if (key in obj) {
        const flag = normalizeFlag(obj[key]);
        if (flag !== null) return flag;
      }
    }

    return true;
  }

  function normalizeOptionEntry(value, source = '') {
    if (typeof value === 'string') {
      const name = cleanText(value);
      if (!name || name.length < 2 || name.length > 40) return null;
      if (/^(옵션|선택|추가|기본)$/i.test(name)) return null;
      return { name, price: 0, source };
    }

    if (!value || typeof value !== 'object' || !isExplicitlySelected(value)) return null;

    let name = '';
    for (const key of OPTION_NAME_KEYS) {
      name = cleanText(value[key]);
      if (name) break;
    }

    if (!name || name.length < 2 || name.length > 60) return null;
    if (/^(옵션|선택|추가|기본)$/i.test(name)) return null;

    let price = 0;
    for (const key of OPTION_PRICE_KEYS) {
      price = normalizeWanPrice(value[key]);
      if (price > 0) break;
    }

    return { name, price, source };
  }

  function collectOptionsFromNode(node, source, bucket, depth = 0) {
    if (depth > 4 || node == null) return;

    if (Array.isArray(node)) {
      for (const item of node) {
        const option = normalizeOptionEntry(item, source);
        if (option) bucket.push(option);
        else if (item && typeof item === 'object') {
          collectOptionsFromNode(item, source, bucket, depth + 1);
        }
      }
      return;
    }

    if (typeof node === 'string') {
      const option = normalizeOptionEntry(node, source);
      if (option) bucket.push(option);
      return;
    }

    if (!node || typeof node !== 'object') return;

    const direct = normalizeOptionEntry(node, source);
    if (direct) bucket.push(direct);

    for (const [key, value] of Object.entries(node)) {
      if (OPTION_KEY_PATTERN.test(key)) {
        collectOptionsFromNode(value, `${source}.${key}`, bucket, depth + 1);
      }
    }
  }

  function extractOptionData(vehicleRaw) {
    const collected = [];

    const roots = [
      ['options', vehicleRaw?.options],
      ['optionList', vehicleRaw?.optionList],
      ['optionGroups', vehicleRaw?.optionGroups],
      ['category.options', vehicleRaw?.category?.options],
      ['category.optionList', vehicleRaw?.category?.optionList],
      ['spec.options', vehicleRaw?.spec?.options],
      ['spec.optionList', vehicleRaw?.spec?.optionList],
      ['detail.options', vehicleRaw?.detail?.options],
    ];

    for (const [source, root] of roots) {
      if (root) collectOptionsFromNode(root, source, collected);
    }

    function walkForOptions(node, path = [], depth = 0) {
      if (!node || typeof node !== 'object' || depth > 6) return;

      if (Array.isArray(node)) {
        node.forEach((item, index) => walkForOptions(item, path.concat(String(index)), depth + 1));
        return;
      }

      for (const [key, value] of Object.entries(node)) {
        const nextPath = path.concat(key);
        if (OPTION_KEY_PATTERN.test(key)) {
          collectOptionsFromNode(value, nextPath.join('.'), collected);
        }
        if (value && typeof value === 'object') {
          walkForOptions(value, nextPath, depth + 1);
        }
      }
    }

    walkForOptions(vehicleRaw);

    const options = dedupeOptions(collected).slice(0, 18);
    const optionPrice = options.reduce((sum, option) => sum + (option.price || 0), 0);

    return {
      options,
      optionPrice,
    };
  }

  function getDefaultDetailData() {
    return {
      id: '',
      manufacturer: '',
      model: '',
      badge: '',
      badgeDetail: '',
      year: 0,
      month: 0,
      mileage: 0,
      price: 0,
      fuelType: '',
      transmission: '',
      colorName: '',
      displacement: 0,
      vehicleNo: '',
      sellerId: '',
      sellerName: '',
      dealerName: '',
      registeredDate: '',
      originPrice: 0,
      originBasePrice: 0,
      totalOriginPrice: 0,
      optionPrice: 0,
      options: [],
      insuranceStatus: 'unknown',
      isInsurancePrivate: false,
      accidentAmounts: [],
      hasUnavailablePeriod: false,
      unavailablePeriods: [],
      insuranceCount: 0,
      myDamageCount: 0,
      myDamageAmount: 0,
      otherDamageCount: 0,
      otherDamageAmount: 0,
      isInspectionPrivate: false,
      hasInspection: false,
      hasReplacement: false,
      hasWelding: false,
      hasCorrosion: false,
      hasDiagnosis: false,
      diagFrameReplacement: false,
      diagPanelReplacement: false,
      diagnosisTier: 'BASIC',
      rankCounts: null,
      inspectionExchangeCount: 0,
      inspectionSheetMetalCount: 0,
      hasRentalHistory: false,
      hasUsageChange: false,
      ownerChangeCount: 0,
      marketPriceData: null,
      dealerSalesCount: 0,
      warrantyExpired: false,
      warrantyBodyMonth: 0,
      warrantyBodyMileage: 0,
      firstRegistrationDate: '',
    };
  }

  function parseVehicle(data) {
    if (!data) return {};

    const cat = data.category || {};
    const adv = data.advertisement || {};
    const spec = data.spec || {};
    const contact = data.contact || {};
    const warranty = cat.warranty || {};
    const optionData = extractOptionData(data);

    const ym = String(cat.yearMonth || '');
    let year = 0;
    let month = 0;

    if (cat.formYear) {
      year = parseInt(cat.formYear, 10) - 2000;
    } else if (ym.length >= 4) {
      year = parseInt(ym.slice(0, 4), 10) - 2000;
    }

    if (ym.length >= 6) {
      month = parseInt(ym.slice(4, 6), 10);
    }

    const originBasePrice = normalizeWanPrice(cat.originPrice);
    const totalOriginPrice = originBasePrice + (optionData.optionPrice || 0);

    return {
      manufacturer: pickFirstText(cat.manufacturerName, cat.manufacturer),
      model: pickFirstText(cat.modelName, cat.modelGroupName, cat.model),
      badge: pickFirstText(cat.gradeName, cat.grade, cat.badgeName),
      badgeDetail: pickFirstText(cat.gradeDetailName, cat.subGradeName, cat.trimName),
      year,
      month,
      mileage: toNumber(spec.mileage),
      price: normalizeWanPrice(adv.price),
      fuelType: pickFirstText(spec.fuelName, spec.fuelTypeName, spec.fuelType),
      transmission: pickFirstText(spec.transmissionName, spec.transmission, spec.gearboxName),
      colorName: pickFirstText(spec.colorName, spec.outerColorName),
      displacement: toNumber(spec.displacement),
      vehicleNo: cleanText(data.vehicleNo),
      sellerId: cleanText(contact.userId),
      sellerName: pickFirstText(contact.userName, contact.name, contact.userNm),
      dealerName: pickFirstText(contact.userName, contact.name, contact.userNm),
      registeredDate: pickFirstText(adv.insertDate, adv.createdAt, adv.regDate),
      originPrice: originBasePrice,
      originBasePrice,
      totalOriginPrice,
      optionPrice: optionData.optionPrice,
      options: optionData.options,
      hasDiagnosis: !!adv.diagnosisCar,
      warrantyBodyMonth: toNumber(warranty.bodyMonth),
      warrantyBodyMileage: toNumber(warranty.bodyMileage),
      firstRegistrationDate: pickFirstText(
        data.firstRegistrationDate,
        data.registrationDate,
        data.registerDate,
        ym.length >= 6 ? `${ym.slice(0, 4)}-${ym.slice(4, 6)}-01` : ''
      ),
    };
  }

  function parseRecord(data) {
    const result = {
      insuranceStatus: 'unknown',
      isInsurancePrivate: false,
      accidentAmounts: [],
      hasUnavailablePeriod: false,
      unavailablePeriods: [],
      insuranceCount: 0,
      myDamageCount: 0,
      myDamageAmount: 0,
      otherDamageCount: 0,
      otherDamageAmount: 0,
      hasRentalHistory: false,
      hasUsageChange: false,
      ownerChangeCount: 0,
      firstRegistrationDate: '',
    };

    if (!data) return result;

    if (data.openData === false) {
      result.insuranceStatus = 'private';
      result.isInsurancePrivate = true;
      return result;
    }

    result.insuranceStatus = 'available';
    result.firstRegistrationDate = cleanText(data.firstDate);
    result.myDamageCount = toNumber(data.myAccidentCnt);
    result.myDamageAmount = toNumber(data.myAccidentCost);
    result.otherDamageCount = toNumber(data.otherAccidentCnt);
    result.otherDamageAmount = toNumber(data.otherAccidentCost);
    result.insuranceCount = result.myDamageCount + result.otherDamageCount;

    const accidents = data.accidents || [];
    for (const accident of accidents) {
      const amount = toNumber(accident.insuranceBenefit);
      if (amount > 0) {
        result.accidentAmounts.push(amount);
      }
    }

    if (result.accidentAmounts.length === 0 && result.myDamageAmount > 0) {
      const count = result.myDamageCount || 1;
      const perDamage = Math.round(result.myDamageAmount / count);
      for (let i = 0; i < count; i += 1) {
        result.accidentAmounts.push(perDamage);
      }
    }

    result.ownerChangeCount = toNumber(data.ownerChangeCnt);

    const periods = [];
    for (let i = 1; i <= 5; i += 1) {
      const period = cleanText(data[`notJoinDate${i}`]);
      if (period) periods.push(period);
    }

    if (periods.length > 0) {
      result.hasUnavailablePeriod = true;
      result.unavailablePeriods = periods;
    }

    const useHistory = Array.isArray(data.carInfoUse1s) ? data.carInfoUse1s : [];
    if (useHistory.some((useType) => String(useType) === '3')) {
      result.hasRentalHistory = true;
    }

    if (useHistory.length > 1) {
      const unique = new Set(useHistory.map(String));
      if (unique.size > 1) result.hasUsageChange = true;
    }

    return result;
  }

  function parseInspection(data) {
    const result = {
      isInspectionPrivate: false,
      hasInspection: false,
      hasReplacement: false,
      hasWelding: false,
      hasCorrosion: false,
      rankCounts: null,
      inspectionExchangeCount: 0,
      inspectionSheetMetalCount: 0,
    };

    if (!data) return result;

    const formats = data.formats || [];
    const master = data.master;

    if (!master && formats.length === 0) return result;

    result.hasInspection = true;

    let rentalFromInspection = false;
    if (master?.detail?.usageChangeTypes?.length > 0) {
      const usageChangeTypes = master.detail.usageChangeTypes;
      if (usageChangeTypes.some((type) => type.code === '1' || type.title === '렌트')) {
        rentalFromInspection = true;
      }
    }

    const counts = {
      B: { X: 0, W: 0, C: 0 },
      A: { X: 0, W: 0, C: 0 },
      TWO: { X: 0, W: 0, C: 0 },
      ONE: { X: 0, W: 0, C: 0 },
    };

    const outers = data.outers || [];
    for (const item of outers) {
      const attrs = item.attributes || [];
      const statuses = item.statusTypes || [];

      let rank = 'ONE';
      if (attrs.includes('RANK_B')) rank = 'B';
      else if (attrs.includes('RANK_A')) rank = 'A';
      else if (attrs.includes('RANK_TWO')) rank = 'TWO';

      for (const status of statuses) {
        const code = String(status.code || '').toUpperCase();
        if (code === 'X') {
          counts[rank].X += 1;
          result.hasReplacement = true;
          result.inspectionExchangeCount += 1;
        } else if (code === 'W') {
          counts[rank].W += 1;
          result.hasWelding = true;
          result.inspectionSheetMetalCount += 1;
        } else if (code === 'C') {
          counts[rank].C += 1;
          result.hasCorrosion = true;
        } else if (code === 'T') {
          counts[rank].C += 1;
        }
      }
    }

    if (formats.includes('IMAGE') && outers.length === 0 && master) {
      result.hasReplacement = !!(master.accdient || master.accident);
    }

    const hasAnyCounts = Object.values(counts).some((rank) => rank.X + rank.W + rank.C > 0);
    if (hasAnyCounts) {
      result.rankCounts = counts;
    }

    result._rentalFromInspection = rentalFromInspection;

    return result;
  }

  function parseDiagnosis(data) {
    const result = {
      hasDiagnosis: false,
      diagFrameReplacement: false,
      diagPanelReplacement: false,
      diagnosisTier: 'BASIC',
    };

    if (!data || data.error) return result;

    const diagnosis = data.diagnosis || data.result || data;
    if (!diagnosis.tier && !diagnosis.grade && !diagnosis.diagnosisType && !diagnosis.frameItems) {
      return result;
    }

    result.hasDiagnosis = true;
    result.diagnosisTier = diagnosis.tier || diagnosis.grade || diagnosis.diagnosisType || 'BASIC';

    const frameItems = diagnosis.frameItems || diagnosis.skeletonItems || [];
    result.diagFrameReplacement = frameItems.some((item) =>
      ['EXCHANGE', 'REPLACED', 'X'].includes(String(item.state || '').toUpperCase())
    );

    const panelItems = diagnosis.panelItems || diagnosis.outerPanelItems || [];
    result.diagPanelReplacement = panelItems.some((item) =>
      ['EXCHANGE', 'REPLACED', 'X'].includes(String(item.state || '').toUpperCase())
    );

    return result;
  }

  function calcWarrantyExpired(firstDate, warrantyMonths, mileage, warrantyMileage) {
    if (!firstDate || !warrantyMonths) return true;

    const firstRegistration = new Date(firstDate);
    if (Number.isNaN(firstRegistration.getTime())) return true;

    const expiryDate = new Date(firstRegistration);
    expiryDate.setMonth(expiryDate.getMonth() + warrantyMonths);

    const dateExpired = new Date() > expiryDate;
    const mileageExpired = warrantyMileage > 0 && mileage > warrantyMileage;

    return dateExpired || mileageExpired;
  }

  async function fetchRecordData(carId, vehicleNo) {
    const baseUrl = `${API_BASE}/v1/readside/record/vehicle/${carId}/open`;
    const urls = [];

    if (vehicleNo) {
      urls.push(`${baseUrl}?vehicleNo=${encodeURIComponent(vehicleNo)}`);
    }
    urls.push(baseUrl);

    const tried = new Set();
    for (const url of urls) {
      if (tried.has(url)) continue;
      tried.add(url);

      const data = await fetchJson(url);
      if (data) return data;
    }

    return null;
  }

  function getInsuranceVisibilityHint(vehicleRaw) {
    const accident = vehicleRaw?.condition?.accident || {};
    const recordView = normalizeFlag(accident.recordView);
    const resumeView = normalizeFlag(accident.resumeView);

    if (recordView === false && resumeView === false) return 'private';
    if (recordView === true || resumeView === true) return 'available';
    return 'unknown';
  }

  function buildMarketQuery(vehicleData, yearWindow = 1, modelField = 'ModelGroup') {
    const fullYear = vehicleData.year > 0 ? 2000 + vehicleData.year : 0;
    let query = `(And.Hidden.N._.CarType.A.`;
    query += `Manufacturer.${encodeURIComponent(vehicleData.manufacturer)}.`;
    query += `${modelField}.${encodeURIComponent(vehicleData.model)}.`;

    if (fullYear > 0 && Number.isFinite(yearWindow)) {
      query += `FormYear.${fullYear - yearWindow}_.FormYear.${fullYear + yearWindow}.`;
    }

    query += ')';
    return query;
  }

  function buildMarketSearchUrl(query, offset = 0, limit = 40) {
    return `${API_BASE}/search/car/list/general?count=true&q=${query}&sr=|PriceAsc|${offset}|${limit}`;
  }

  function extractMarketCount(data) {
    return (
      toNumber(data?.Count) ||
      toNumber(data?.TotalCount) ||
      toNumber(data?.count) ||
      toNumber(data?.totalCount) ||
      0
    );
  }

  function normalizeMarketListing(item) {
    const id = cleanText(
      String(item?.Id ?? item?.id ?? item?.VehicleId ?? item?.vehicleId ?? '')
    );
    const price = normalizeWanPrice(item?.Price ?? item?.price);

    if (!id || !price) return null;

    return {
      id,
      price,
      mileage: toNumber(item?.Mileage ?? item?.mileage),
      year: toNumber(item?.FormYear ?? item?.formYear ?? item?.Year ?? item?.year),
      month: toNumber(item?.Month ?? item?.month),
      badge: pickFirstText(item?.BadgeDetail, item?.Badge, item?.GradeName, item?.gradeName),
      fuelType: pickFirstText(item?.FuelName, item?.fuelName, item?.FuelType),
      transmission: pickFirstText(item?.TransmissionName, item?.transmissionName, item?.Transmission),
      dealerName: pickFirstText(item?.DealerName, item?.dealerName, item?.SellerName),
      location: pickFirstText(item?.OfficeName, item?.CityName, item?.Region),
    };
  }

  function dedupeListings(listings) {
    const map = new Map();
    for (const listing of listings) {
      if (listing?.id && !map.has(listing.id)) {
        map.set(listing.id, listing);
      }
    }
    return Array.from(map.values());
  }

  function tokenizeComparableText(value) {
    return new Set(
      cleanText(value)
        .toLowerCase()
        .split(/[\s/(),.-]+/)
        .map((token) => token.trim())
        .filter((token) => token.length >= 2)
    );
  }

  function getTextOverlapScore(a, b) {
    const aTokens = tokenizeComparableText(a);
    const bTokens = tokenizeComparableText(b);
    if (aTokens.size === 0 || bTokens.size === 0) return 0;

    let overlap = 0;
    for (const token of aTokens) {
      if (bTokens.has(token)) overlap += 1;
    }

    return overlap / Math.max(aTokens.size, bTokens.size);
  }

  function buildComparableMeta(listing, vehicleData) {
    const fullYear = vehicleData.year ? 2000 + vehicleData.year : 0;
    const currentPrice = vehicleData.price || 0;
    const currentMileage = vehicleData.mileage || 0;

    const priceGap = Math.abs((listing.price || 0) - currentPrice);
    const priceGapRatio = currentPrice > 0 ? priceGap / currentPrice : 0;
    const yearGap = fullYear > 0 && listing.year > 0 ? Math.abs(listing.year - fullYear) : 0;
    const mileageGap = currentMileage > 0 && listing.mileage > 0 ? Math.abs(listing.mileage - currentMileage) : 0;
    const fuelMismatch = vehicleData.fuelType && listing.fuelType && vehicleData.fuelType !== listing.fuelType ? 1 : 0;
    const transmissionMismatch = vehicleData.transmission && listing.transmission && vehicleData.transmission !== listing.transmission ? 1 : 0;
    const badgeOverlap = getTextOverlapScore(listing.badge, vehicleData.badgeDetail || vehicleData.badge);

    let score = 0;
    score += priceGapRatio * 10;
    score += yearGap * 1.7;
    score += Math.min(4, mileageGap / 20000);
    score += fuelMismatch * 1.5;
    score += transmissionMismatch * 1.1;
    score += (1 - badgeOverlap) * 1.8;

    const matchReasons = [];
    if (!fuelMismatch && vehicleData.fuelType) matchReasons.push(vehicleData.fuelType);
    if (!transmissionMismatch && vehicleData.transmission) matchReasons.push(vehicleData.transmission);
    if (yearGap <= 1 && listing.year) matchReasons.push(`연식±${yearGap}년`);
    if (mileageGap <= 15000 && listing.mileage) matchReasons.push('주행거리 유사');
    if (badgeOverlap >= 0.5 && listing.badge) matchReasons.push('트림 유사');

    return {
      comparableScore: Math.round(score * 100) / 100,
      matchSummary: matchReasons.slice(0, 3).join(' · '),
    };
  }

  async function collectMarketResults(query) {
    const head = await fetchJson(buildMarketSearchUrl(query, 0, 1));
    if (!head) return { totalCount: 0, results: [] };

    const totalCount = extractMarketCount(head) || (head.SearchResults?.length || 0);
    const windows = [{ offset: 0, limit: 40 }];

    if (totalCount > 40) {
      windows.push({ offset: Math.max(0, Math.floor(totalCount / 2) - 20), limit: 40 });
    }
    if (totalCount > 80) {
      windows.push({ offset: Math.max(0, totalCount - 40), limit: 40 });
    }

    const uniqueWindows = [];
    const seen = new Set();
    for (const windowInfo of windows) {
      const key = `${windowInfo.offset}:${windowInfo.limit}`;
      if (!seen.has(key)) {
        seen.add(key);
        uniqueWindows.push(windowInfo);
      }
    }

    const pages = await Promise.all(
      uniqueWindows.map(({ offset, limit }) => fetchJson(buildMarketSearchUrl(query, offset, limit)))
    );

    const normalized = dedupeListings(
      pages
        .flatMap((page) => page?.SearchResults || [])
        .map(normalizeMarketListing)
        .filter(Boolean)
    );

    return {
      totalCount: totalCount || normalized.length,
      results: normalized,
    };
  }

  async function fetchMarketPrices(vehicleData) {
    if (!vehicleData?.manufacturer || !vehicleData?.model) return null;

    const strategies = [
      { yearWindow: 1, modelField: 'ModelGroup' },
      { yearWindow: 2, modelField: 'ModelGroup' },
      { yearWindow: 3, modelField: 'ModelGroup' },
      { yearWindow: null, modelField: 'ModelGroup' },
      { yearWindow: 2, modelField: 'Model' },
    ];

    let best = { totalCount: 0, results: [] };
    for (const strategy of strategies) {
      const query = buildMarketQuery(vehicleData, strategy.yearWindow, strategy.modelField);
      const candidate = await collectMarketResults(query);

      if (candidate.results.length > best.results.length) {
        best = candidate;
      }

      if (candidate.results.length >= 12) break;
    }

    const prices = best.results
      .map((result) => result.price)
      .filter((price) => price > 0)
      .sort((a, b) => a - b);

    if (prices.length < 2) return null;

    const mid = Math.floor(prices.length / 2);
    const median = prices.length % 2 === 0 ? (prices[mid - 1] + prices[mid]) / 2 : prices[mid];
    const currentPrice = vehicleData.price || 0;

    const comparables = best.results
      .filter((result) => result.id !== String(vehicleData.id || ''))
      .sort((a, b) => {
        const aMeta = buildComparableMeta(a, vehicleData);
        const bMeta = buildComparableMeta(b, vehicleData);
        if (aMeta.comparableScore !== bMeta.comparableScore) {
          return aMeta.comparableScore - bMeta.comparableScore;
        }
        return Math.abs(a.price - currentPrice) - Math.abs(b.price - currentPrice);
      })
      .slice(0, 6)
      .map((result) => ({
        ...result,
        priceDiff: result.price - currentPrice,
        ...buildComparableMeta(result, vehicleData),
      }));

    return {
      median,
      count: best.totalCount || prices.length,
      sampleCount: prices.length,
      min: prices[0],
      max: prices[prices.length - 1],
      p25: prices[Math.floor(prices.length * 0.25)],
      p75: prices[Math.floor(prices.length * 0.75)],
      comparables,
    };
  }

  ns.fetchDetailData = async function fetchDetailData(carId) {
    const result = getDefaultDetailData();
    result.id = carId;

    const vehicleRaw = await fetchJson(`${API_BASE}/v1/readside/vehicle/${carId}`);
    if (!vehicleRaw) return result;

    Object.assign(result, parseVehicle(vehicleRaw));

    const recordData = await fetchRecordData(carId, result.vehicleNo);
    const record = parseRecord(recordData);
    Object.assign(result, record);

    const insuranceVisibility = getInsuranceVisibilityHint(vehicleRaw);
    if (result.insuranceStatus === 'unknown' && insuranceVisibility === 'private') {
      result.insuranceStatus = 'private';
      result.isInsurancePrivate = true;
    }

    const inspectionData = await fetchJson(`${API_BASE}/v1/readside/inspection/vehicle/${carId}`);
    const inspection = parseInspection(inspectionData);
    result.hasInspection = inspection.hasInspection;
    result.hasReplacement = inspection.hasReplacement;
    result.hasWelding = inspection.hasWelding;
    result.hasCorrosion = inspection.hasCorrosion;
    result.rankCounts = inspection.rankCounts;
    result.inspectionExchangeCount = inspection.inspectionExchangeCount;
    result.inspectionSheetMetalCount = inspection.inspectionSheetMetalCount;

    if (inspection._rentalFromInspection) {
      result.hasRentalHistory = true;
    }

    if (result.hasDiagnosis) {
      const diagnosisData = await fetchJson(`${API_BASE}/v1/readside/diagnosis/vehicle/${carId}`);
      Object.assign(result, parseDiagnosis(diagnosisData));
    }

    result.warrantyExpired = calcWarrantyExpired(
      result.firstRegistrationDate,
      result.warrantyBodyMonth,
      result.mileage,
      result.warrantyBodyMileage
    );

    result.marketPriceData = await fetchMarketPrices(result);

    console.log(`[엔카점수] carId=${carId} 데이터:`, {
      price: result.price,
      originBasePrice: result.originBasePrice,
      optionPrice: result.optionPrice,
      totalOriginPrice: result.totalOriginPrice,
      insuranceStatus: result.insuranceStatus,
      accidents: result.accidentAmounts.length,
      ownerChanges: result.ownerChangeCount,
      rental: result.hasRentalHistory,
      inspection: result.hasInspection,
      exchange: result.inspectionExchangeCount,
      comparables: result.marketPriceData?.comparables?.length || 0,
    });

    return result;
  };

  ns.fetchCarData = ns.fetchDetailData;
})(window.EncarScoring = window.EncarScoring || {});
