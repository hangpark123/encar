/**
 * 엔카 중고차 품질 점수 - 콘텐츠 스크립트
 *
 * 지원 페이지:
 *   - 리스트: car.encar.com/list/*, www.encar.com/dc/dc_carsearchlist.do
 *   - 상세: fem.encar.com/cars/detail/*, car.encar.com/detail/*
 */

((ns) => {
  // ─── 상태 ───
  const processedCards = new Set();
  const detailDataCache = new Map();
  const pendingDetailRequests = new Map();
  let isProcessing = false;
  let processedCount = 0;
  let currentWeights = { ...DEFAULT_WEIGHTS };
  let minScoreFilter = 0;
  let tooltip = null;
  let actionMenu = null;
  const LIST_QUICK_FILTERS = [
    { label: '전체', minScore: 0 },
    { label: 'A↑', minScore: 80 },
    { label: 'A+↑', minScore: 90 },
    { label: 'S', minScore: 95 },
  ];

  // ─── 초기화 ───
  chrome.storage.local.get(['weights', 'minScore'], (result) => {
    if (result.weights) currentWeights = result.weights;
    if (result.minScore) minScoreFilter = result.minScore;
  });

  // ─── 페이지 타입 감지 ───
  function detectPageType() {
    const url = window.location.href;

    // 상세 페이지
    if (url.includes('/cars/detail/') || url.includes('/detail/') || url.includes('dc_cardetailview')) {
      return 'detail';
    }

    // 리스트 페이지
    if (url.includes('/list') || url.includes('carsearchlist') || url.includes('carsearch')) {
      return 'list';
    }

    return 'unknown';
  }

  // ─── URL에서 carId 추출 ───
  function getCarIdFromUrl() {
    const url = window.location.href;

    // fem.encar.com/cars/detail/41609341
    const detailMatch = url.match(/\/detail\/(\d+)/);
    if (detailMatch) return detailMatch[1];

    // carid=41609341
    const queryMatch = url.match(/carid=(\d+)/i);
    if (queryMatch) return queryMatch[1];

    return null;
  }

  // ============================================================
  //  상세 페이지 처리
  // ============================================================
  async function initDetailPage() {
    const carId = getCarIdFromUrl();
    if (!carId) {
      console.log('[엔카점수] 상세 페이지에서 carId를 찾을 수 없습니다.');
      return;
    }

    console.log(`[엔카점수] 상세 페이지 분석 시작: carId=${carId}`);

    // 스코어 패널 생성 (로딩 상태)
    const panel = createDetailPanel();
    document.body.appendChild(panel);
    processedCount = 1;

    try {
      isProcessing = true;
      const carData = await ns.fetchDetailData(carId);
      enrichDetailDataFromPage(carData);

      // 점수 계산
      const scoreResult = ns.calculateScore(carData, currentWeights, {});

      // 패널 업데이트
      updateDetailPanel(panel, scoreResult, carData);
      isProcessing = false;
    } catch (err) {
      console.error('[엔카점수] 상세 페이지 분석 실패:', err);
      panel.querySelector('.ep-body').innerHTML =
        '<div style="color:#ff6b6b;padding:16px;">분석 중 오류가 발생했습니다.<br>' + escapeHtml(err.message) + '</div>';
      isProcessing = false;
    }
  }

  function createDetailPanel() {
    const panel = document.createElement('div');
    panel.id = 'encar-score-panel';
    panel.innerHTML = `
      <div class="ep-header">
        <span class="ep-title">품질 점수</span>
        <button class="ep-toggle" title="접기/펼치기">─</button>
      </div>
      <div class="ep-body">
        <div class="ep-loading">
          <div class="encar-ai-spinner"></div>
          <span>차량 분석 중...</span>
        </div>
      </div>
    `;

    const toggleBtn = panel.querySelector('.ep-toggle');
    const body = panel.querySelector('.ep-body');
    toggleBtn.addEventListener('click', () => {
      const hidden = body.style.display === 'none';
      body.style.display = hidden ? '' : 'none';
      toggleBtn.textContent = hidden ? '─' : '+';
    });

    makeDraggable(panel, panel.querySelector('.ep-header'));

    return panel;
  }

  function enrichDetailDataFromPage(carData) {
    const titleEl = document.querySelector(
      'h3[class*="Title"], h2[class*="title"], .car_info_tit, .prod_name, [class*="carName"], [class*="ProductName"]'
    ) || document.querySelector('h3, h2');
    if (titleEl) {
      carData.title = (titleEl.textContent || '').replace(/\s+/g, ' ').trim();
    }

    const pageOptionData = extractPageOptionData();
    if (pageOptionData.options.length > 0) {
      carData.options = mergeOptionEntries(carData.options, pageOptionData.options);
    }

    if ((pageOptionData.optionPrice || 0) > (carData.optionPrice || 0)) {
      carData.optionPrice = pageOptionData.optionPrice;
    }

    const baseOriginPrice = carData.originBasePrice || carData.originPrice || 0;
    if (baseOriginPrice > 0) {
      carData.totalOriginPrice = baseOriginPrice + (carData.optionPrice || 0);
    } else if (!carData.totalOriginPrice && carData.originPrice) {
      carData.totalOriginPrice = carData.originPrice;
    }
  }

  function getScoreLabels() {
    return {
      accident: '사고/보험',
      mileage: '주행거리',
      price: '가격',
      inspection: '성능점검',
      rental: '렌트이력',
      ownerChanges: '소유주변경',
    };
  }

  function getScoreDetails(carData) {
    return {
      accident: getAccidentDetail(carData),
      mileage: getMileageDetail(carData),
      price: getPriceDetail(carData),
      inspection: getInspectionDetail(carData),
      rental: getRentalDetail(carData),
      ownerChanges: getOwnerDetail(carData),
    };
  }

  function updateDetailPanel(panel, scoreResult, carData) {
    const body = panel.querySelector('.ep-body');
    const title = carData.title || `${carData.manufacturer} ${carData.model}`;
    const gradeColor = ns.getGradeColor(scoreResult.grade);
    const pct = Math.max(0, Math.min(100, scoreResult.total));
    const dashLen = Math.round((pct / 100) * 264);

    const labels = getScoreLabels();
    const details = getScoreDetails(carData);

    let html = `
      <div class="ep-hero">
        <svg viewBox="0 0 100 100" class="ep-ring" aria-hidden="true">
          <circle cx="50" cy="50" r="42" fill="none" stroke="rgba(255,255,255,0.06)" stroke-width="6"/>
          <circle cx="50" cy="50" r="42" fill="none" stroke="${gradeColor}" stroke-width="6"
            stroke-dasharray="${dashLen} 264" stroke-linecap="round"
            transform="rotate(-90 50 50)" class="ep-ring-progress"/>
          <text x="50" y="44" text-anchor="middle" fill="#fff" font-size="24" font-weight="800"
            font-family="-apple-system,BlinkMacSystemFont,'Pretendard',sans-serif">${scoreResult.grade}</text>
          <text x="50" y="62" text-anchor="middle" fill="rgba(255,255,255,0.54)" font-size="13" font-weight="600"
            font-family="-apple-system,BlinkMacSystemFont,'Pretendard',sans-serif">${scoreResult.total}점</text>
        </svg>
        <div class="ep-hero-info">
          <div class="ep-car-name">${escapeHtml(title)}</div>
          <div class="ep-car-meta">${buildHeroMeta(carData)}</div>
          <div class="ep-car-price">${carData.price ? formatWan(carData.price) : '가격 정보 없음'}</div>
          <div class="ep-hero-sub">${escapeHtml(buildHeroSubline(carData))}</div>
        </div>
      </div>
    `;

    if (scoreResult.penalty > 0) {
      html += `<div class="ep-penalty">비공개 항목 감점 -${scoreResult.penalty}점</div>`;
    }

    html += buildGlanceHtml(carData);
    html += buildConditionHtml(carData);

    if (getPriceScoreContext(carData).referencePrice > 0) {
      html += buildPriceAnalysisHtml(carData, scoreResult.breakdown.price);
    }

    if (carData.marketPriceData?.comparables?.length > 0) {
      html += buildComparablesHtml(carData);
    }

    html += buildOptionsHtml(carData);
    html += buildMaintenanceHtml(carData);
    html += buildScoreBreakdownHtml(scoreResult, labels, details);
    html += '<button class="ep-ai-btn" id="encar-ai-analyze">AI 종합 분석</button>';

    body.innerHTML = html;

    body.querySelector('#encar-ai-analyze').addEventListener('click', () => {
      showAIModal(scoreResult, carData);
    });
  }

  function buildGlanceHtml(carData) {
    const mileageMetrics = getMileageMetrics(carData);
    const optionMetrics = getOptionMetrics(carData);
    const annualMileage = mileageMetrics.avgAnnualKm
      ? `${formatCompactKm(Math.round(mileageMetrics.avgAnnualKm))}/년`
      : '정보 부족';
    const mileageSub = mileageMetrics.ratio
      ? `예상 대비 ${Math.round(mileageMetrics.ratio * 100)}%`
      : '연식 대비 계산 불가';

    const powertrainValue = [carData.fuelType, carData.transmission].filter(Boolean).join(' / ') || '정보 부족';
    const powertrainSub = [carData.displacement ? `${carData.displacement.toLocaleString()}cc` : '', carData.colorName]
      .filter(Boolean)
      .join(' · ') || '배기량/색상 미확인';

    const warrantyValue = carData.warrantyBodyMonth
      ? (carData.warrantyExpired ? '보증 만료' : '보증 유효')
      : '보증 정보 없음';
    const warrantySub = getWarrantyDetail(carData) || '제조사 보증 데이터 없음';

    const optionValue = optionMetrics.totalCount
      ? `${optionMetrics.totalCount}개 확인`
      : '옵션 미확인';
    const optionSub = carData.optionPrice
      ? `가격 확인 ${optionMetrics.pricedCount}개 · ${formatWan(carData.optionPrice)}`
      : (optionMetrics.totalCount ? `${optionMetrics.confidenceLabel} · 옵션가는 미제공` : '상세 페이지 기준');

    return `
      <div class="ep-section">
        <div class="ep-section-head">한눈에 보기</div>
        <div class="ep-glance-grid">
          <div class="ep-glance-card">
            <span class="ep-glance-label">연평균 주행</span>
            <strong class="ep-glance-value">${escapeHtml(annualMileage)}</strong>
            <span class="ep-glance-sub">${escapeHtml(mileageSub)}</span>
          </div>
          <div class="ep-glance-card">
            <span class="ep-glance-label">파워트레인</span>
            <strong class="ep-glance-value">${escapeHtml(powertrainValue)}</strong>
            <span class="ep-glance-sub">${escapeHtml(powertrainSub)}</span>
          </div>
          <div class="ep-glance-card">
            <span class="ep-glance-label">제조사 보증</span>
            <strong class="ep-glance-value">${escapeHtml(warrantyValue)}</strong>
            <span class="ep-glance-sub">${escapeHtml(warrantySub)}</span>
          </div>
          <div class="ep-glance-card">
            <span class="ep-glance-label">옵션 확인</span>
            <strong class="ep-glance-value">${escapeHtml(optionValue)}</strong>
            <span class="ep-glance-sub">${escapeHtml(optionSub)}</span>
          </div>
        </div>
      </div>
    `;
  }

  function buildPriceAnalysisHtml(carData, priceScore = 0) {
    const { price, marketPriceData: m = null } = carData;
    const min = m?.min || 0;
    const max = m?.max || 0;
    const median = m?.median || 0;
    const p25 = m?.p25 || median || 0;
    const p75 = m?.p75 || median || 0;
    const count = m?.count || 0;
    const sampleCount = m?.sampleCount || 0;
    const baseOriginPrice = carData.originBasePrice || carData.originPrice || 0;
    const totalOriginPrice = getEffectiveOriginPrice(carData);
    const priceContext = getPriceScoreContext(carData);
    const range = max - min || 1;
    const sc = (v) => 20 + Math.max(0, Math.min(1, (v - min) / range)) * 240;
    const gradientId = `ep-gradient-${String(carData.id || 'default').replace(/[^\w-]/g, '')}`;

    const diff = priceContext.referencePrice > 0 ? price - priceContext.referencePrice : 0;
    const diffText = diff > 0 ? `+${diff.toLocaleString()}만원` : diff < 0 ? `${diff.toLocaleString()}만원` : '동일';
    const diffColor = diff > 0 ? '#f87171' : diff < 0 ? '#4ade80' : '#888';
    const retention = totalOriginPrice > 0 ? Math.round((price / totalOriginPrice) * 100) : 0;
    const pricingNote = [];

    if (baseOriginPrice > 0) {
      pricingNote.push(`엔카 API 기본가 ${formatWan(baseOriginPrice)}`);
    }
    if (carData.optionPrice > 0) {
      pricingNote.push(`확인된 옵션가 ${formatWan(carData.optionPrice)} 반영`);
    } else if (carData.options?.length) {
      pricingNote.push('옵션 목록은 확인됐지만 옵션가는 미제공');
    } else if (baseOriginPrice > 0) {
      pricingNote.push('옵션 미포함');
    }
    if (priceContext.mode === 'origin') {
      pricingNote.push('비교 매물 표본이 부족해 총 출고가 추정 기준으로 평가');
    }
    if (sampleCount && count && sampleCount !== count) {
      pricingNote.push(`가격 표본 ${sampleCount}대 기준`);
    }

    let html = '<div class="ep-section"><div class="ep-section-head">시세 분석</div>';

    if (priceContext.referencePrice > 0) {
      html += `
        <div class="ep-price-eval">
          <div class="ep-price-eval-top">
            <span class="ep-price-pill ep-price-pill-${priceContext.tier.tone}">${escapeHtml(priceContext.tier.label)}</span>
            <span class="ep-price-score">가격점수 ${Number(priceScore || 0).toFixed(1)} / ${currentWeights.price}</span>
          </div>
          <div class="ep-price-ratio">
            현재가는 <strong>${priceContext.referenceLabel}</strong>의 <strong>${priceContext.pricePercent}%</strong>
          </div>
          <div class="ep-price-guide">
            메리트 구간 ${priceContext.recommendedPrice ? `${formatWan(priceContext.recommendedPrice)} 이하` : '계산 불가'} · 적정 상단 ${priceContext.upperFairPrice ? `${formatWan(priceContext.upperFairPrice)} 내외` : '계산 불가'}
          </div>
        </div>
      `;
    }

    if (median > 0 && max > min) {
      html += `
        <div class="ep-price-chart">
          <svg viewBox="0 0 280 50" class="ep-price-svg">
            <defs>
              <linearGradient id="${gradientId}" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stop-color="#4ade80" stop-opacity="0.35"/>
                <stop offset="50%" stop-color="#fbbf24" stop-opacity="0.35"/>
                <stop offset="100%" stop-color="#f87171" stop-opacity="0.35"/>
              </linearGradient>
            </defs>
            <rect x="20" y="18" width="240" height="8" rx="4" fill="#1a1a28"/>
            <rect x="20" y="18" width="240" height="8" rx="4" fill="url(#${gradientId})"/>
            <rect x="${sc(p25)}" y="15" width="${Math.max(sc(p75) - sc(p25), 4)}" height="14" rx="4" fill="rgba(255,255,255,0.06)"/>
            <line x1="${sc(median)}" y1="10" x2="${sc(median)}" y2="34" stroke="#fbbf24" stroke-width="1.5" stroke-dasharray="3,2"/>
            <text x="${sc(median)}" y="8" text-anchor="middle" fill="rgba(251,191,36,0.5)" font-size="8" font-family="inherit">중앙</text>
            <circle cx="${sc(price)}" cy="22" r="6" fill="${diffColor}" stroke="#fff" stroke-width="1.5"/>
            <text x="20" y="46" fill="#444" font-size="9" font-family="inherit">${min.toLocaleString()}만</text>
            <text x="260" y="46" fill="#444" font-size="9" text-anchor="end" font-family="inherit">${max.toLocaleString()}만</text>
          </svg>
        </div>
      `;
    }

    html += `
      <div class="ep-price-stats">
        <div class="ep-stat">
          <span class="ep-stat-label">${priceContext.mode === 'market' ? '시세 중앙값' : '평가 기준가'}</span>
          <span class="ep-stat-value">${priceContext.referencePrice > 0 ? formatManUnit(priceContext.referencePrice) : '미제공'}</span>
        </div>
        <div class="ep-stat">
          <span class="ep-stat-label">${priceContext.mode === 'market' ? '등록 매물수' : '평가 방식'}</span>
          <span class="ep-stat-value">${priceContext.mode === 'market' ? `${count}대` : '감가 평가'}</span>
        </div>
        <div class="ep-stat">
          <span class="ep-stat-label">${priceContext.mode === 'market' ? '시세 대비' : '기준 대비'}</span>
          <span class="ep-stat-value" style="color:${diffColor}">${diffText}</span>
        </div>
      </div>
    `;

    if (baseOriginPrice > 0 || carData.optionPrice > 0) {
      html += `
        <div class="ep-origin-grid">
          <div class="ep-origin-item">
            <span class="ep-origin-label">기본 출고가</span>
            <strong class="ep-origin-value">${baseOriginPrice > 0 ? formatWan(baseOriginPrice) : '미제공'}</strong>
          </div>
          <div class="ep-origin-item">
            <span class="ep-origin-label">옵션가 추정</span>
            <strong class="ep-origin-value">${carData.optionPrice > 0 ? formatWan(carData.optionPrice) : '미제공'}</strong>
          </div>
          <div class="ep-origin-item">
            <span class="ep-origin-label">총 출고가 추정</span>
            <strong class="ep-origin-value">${totalOriginPrice > 0 ? formatWan(totalOriginPrice) : '미제공'}</strong>
          </div>
          <div class="ep-origin-item">
            <span class="ep-origin-label">잔존가율</span>
            <strong class="ep-origin-value">${retention > 0 ? `${retention}%` : '계산 불가'}</strong>
          </div>
        </div>
      `;
    }

    html += `<div class="ep-note">${escapeHtml(pricingNote.join(' · ') || '등록된 호가 기준 분석')}</div>`;
    html += '</div>';
    return html;
  }

  function buildComparablesHtml(carData) {
    const comps = carData.marketPriceData.comparables;
    if (!comps || comps.length === 0) return '';

    let html = '<div class="ep-section"><div class="ep-section-head">비슷한 매물</div><div class="ep-section-desc">가격 근접도에 연식, 주행거리, 연료, 트림 유사도를 함께 반영</div><div class="ep-comps">';

    for (const c of comps.slice(0, 5)) {
      const link = c.id ? `https://fem.encar.com/cars/detail/${c.id}` : '#';
      const meta = [
        c.year ? `${c.year}년` : '',
        c.mileage ? formatCompactKm(c.mileage) : '',
        c.fuelType || '',
      ].filter(Boolean).join(' · ');
      const pd = c.priceDiff ?? (c.price - carData.price);
      const pdText = pd > 0 ? `현재 매물보다 +${pd.toLocaleString()}만` : pd < 0 ? `현재 매물보다 ${pd.toLocaleString()}만` : '현재 매물과 동일';
      const pdColor = pd > 0 ? '#f87171' : pd < 0 ? '#4ade80' : '#666';

      html += `
        <a class="ep-comp" href="${link}">
          <div class="ep-comp-top">
            <span class="ep-comp-name">${escapeHtml(c.badge || carData.badgeDetail || carData.model)}</span>
            <span class="ep-comp-price">${formatWan(c.price)}</span>
          </div>
          <div class="ep-comp-bottom">
            <span class="ep-comp-meta">${escapeHtml(meta || '세부 정보 없음')}</span>
            <span class="ep-comp-diff" style="color:${pdColor}">${pdText}</span>
          </div>
          ${c.matchSummary ? `<div class="ep-comp-match">${escapeHtml(c.matchSummary)}</div>` : ''}
        </a>
      `;
    }

    html += '</div>';
    html += '<div class="ep-note">등록된 호가 기준, 실거래가와 다를 수 있음</div>';
    html += '</div>';
    return html;
  }

  function buildOptionsHtml(carData) {
    const options = Array.isArray(carData.options) ? carData.options : [];
    if (options.length === 0 && !carData.optionPrice) return '';
    const optionMetrics = getOptionMetrics(carData);

    const visibleOptions = options.slice(0, 12);
    const moreCount = Math.max(0, options.length - visibleOptions.length);
    const optionNote = carData.optionPrice
      ? `${optionMetrics.confidenceLabel} · 선택 옵션가 ${formatWan(carData.optionPrice)}를 총 출고가 평가에 반영`
      : `${optionMetrics.confidenceLabel} · 옵션 이름은 확인했지만 가격이 없어 총 출고가에는 반영하지 못함`;

    let html = `
      <div class="ep-section">
        <div class="ep-section-head">확인된 옵션</div>
        <div class="ep-section-desc">엔카 상세 응답과 페이지에서 확인된 선택 옵션 기준</div>
        <div class="ep-option-kpis">
          <div class="ep-option-kpi">
            <span class="ep-option-kpi-label">가격 확인</span>
            <strong class="ep-option-kpi-value">${optionMetrics.pricedCount}개</strong>
          </div>
          <div class="ep-option-kpi">
            <span class="ep-option-kpi-label">이름만 확인</span>
            <strong class="ep-option-kpi-value">${optionMetrics.unpricedCount}개</strong>
          </div>
          <div class="ep-option-kpi">
            <span class="ep-option-kpi-label">신뢰도</span>
            <strong class="ep-option-kpi-value">${escapeHtml(optionMetrics.confidenceShort)}</strong>
          </div>
        </div>
        <div class="ep-options">
    `;

    for (const option of visibleOptions) {
      html += `
        <div class="ep-option-chip">
          <span class="ep-option-name">${escapeHtml(option.name)}</span>
          ${option.price ? `<span class="ep-option-price">+${formatManUnit(option.price)}</span>` : ''}
        </div>
      `;
    }

    if (moreCount > 0) {
      html += `<div class="ep-option-more">+${moreCount}개 옵션 더 있음</div>`;
    }

    html += `</div><div class="ep-note">${escapeHtml(optionNote)}</div></div>`;
    return html;
  }

  function buildMaintenanceHtml(carData) {
    const items = getMaintenanceItems(carData);
    if (items.length === 0) return '';

    let html = `
      <div class="ep-section">
        <div class="ep-section-head">예상 점검 포인트</div>
        <div class="ep-section-desc">연식, 주행거리, 연료 기준의 보수적 체크리스트</div>
        <div class="ep-maint-grid">
    `;

    for (const item of items) {
      html += `
        <div class="ep-maint-card">
          <div class="ep-maint-title">${escapeHtml(item.title)}</div>
          <div class="ep-maint-body">${escapeHtml(item.detail)}</div>
        </div>
      `;
    }

    html += '</div></div>';
    return html;
  }

  function buildScoreBreakdownHtml(scoreResult, labels, details) {
    let html = '<div class="ep-section"><div class="ep-section-head">항목별 점수</div>';
    let idx = 0;

    for (const [key, score] of Object.entries(scoreResult.breakdown)) {
      const max = currentWeights[key] || 0;
      const itemPct = max > 0 ? Math.round((score / max) * 100) : 0;
      const color = itemPct >= 80 ? '#4ade80' : itemPct >= 50 ? '#fbbf24' : '#f87171';
      html += `
        <div class="ep-item">
          <div class="ep-item-top">
            <span class="ep-item-label">${labels[key] || key}</span>
            <span class="ep-item-val" style="color:${color}">${score.toFixed(1)} / ${max}</span>
          </div>
          <div class="ep-bar"><div class="ep-bar-fill" style="width:${itemPct}%;background:${color};animation-delay:${idx * 0.08}s"></div></div>
          ${details[key] ? `<div class="ep-item-sub">${escapeHtml(details[key])}</div>` : ''}
        </div>
      `;
      idx += 1;
    }

    html += '</div>';
    return html;
  }

  function buildConditionHtml(carData) {
    const chips = [];

    if (carData.insuranceStatus === 'private') {
      chips.push(['보험이력 비공개', 'red']);
    } else if (carData.insuranceStatus === 'unknown') {
      chips.push(['보험이력 확인 불가', 'gray']);
    } else if ((carData.accidentAmounts || []).length === 0 && !carData.myDamageCount) {
      chips.push(['무사고', 'green']);
    } else {
      chips.push([`사고 ${carData.myDamageCount || carData.accidentAmounts?.length || 0}건`, 'red']);
    }

    if (carData.isInspectionPrivate) {
      chips.push(['점검 비공개', 'red']);
    } else if (carData.hasDiagnosis) {
      chips.push(['엔카진단', 'green']);
    } else if (carData.hasInspection) {
      const parts = [];
      if (carData.inspectionExchangeCount > 0) parts.push(`교환${carData.inspectionExchangeCount}`);
      if (carData.inspectionSheetMetalCount > 0) parts.push(`판금${carData.inspectionSheetMetalCount}`);
      if (carData.hasCorrosion) parts.push('부식');
      chips.push([parts.length > 0 ? parts.join(' · ') : '점검양호', parts.length > 0 ? 'yellow' : 'green']);
    } else {
      chips.push(['미점검', 'gray']);
    }

    if (carData.hasRentalHistory) {
      chips.push(['렌트이력', 'red']);
    } else if (carData.hasUsageChange) {
      chips.push(['용도변경', 'yellow']);
    }

    const oc = carData.ownerChangeCount || 0;
    if (oc === 0) chips.push(['1인소유', 'green']);
    else if (oc <= 2) chips.push([`소유주 ${oc + 1}인`, 'blue']);
    else chips.push([`소유주 ${oc + 1}인`, 'yellow']);

    if (carData.warrantyBodyMonth) {
      chips.push([carData.warrantyExpired ? '제조사보증 만료' : '제조사보증 유효', carData.warrantyExpired ? 'red' : 'green']);
    }

    if (carData.hasUnavailablePeriod) {
      chips.push(['보험미가입기간 감점', 'yellow']);
    }

    if (chips.length === 0) return '';

    let html = '<div class="ep-section"><div class="ep-section-head">차량 상태</div><div class="ep-chips">';
    for (const [text, type] of chips) {
      html += `<span class="ep-chip ep-chip-${type}">${escapeHtml(text)}</span>`;
    }
    html += '</div></div>';
    return html;
  }

  function extractPageOptionData() {
    const options = [];
    let optionPrice = 0;
    const headingRegex = /(이 차만의 옵션|옵션|주요 옵션|선택 옵션|추가 옵션)/i;

    const headingNodes = Array.from(
      document.querySelectorAll('h2, h3, h4, dt, strong, button, p, span')
    ).filter((node) => {
      const text = normalizeInlineText(node.textContent || '');
      return text && text.length <= 24 && headingRegex.test(text);
    });

    const seenContainers = new Set();
    const containers = [];
    for (const node of headingNodes) {
      const container = node.closest('section, article, [class*="section"], [class*="wrap"], [class*="box"], div');
      if (!container || seenContainers.has(container)) continue;
      seenContainers.add(container);
      containers.push(container);
      if (containers.length >= 4) break;
    }

    for (const container of containers) {
      const rawText = container.innerText || container.textContent || '';
      const containerText = normalizeInlineText(rawText);
      const totalOptionPrice = extractOptionPriceFromText(containerText);
      if (totalOptionPrice > optionPrice) {
        optionPrice = totalOptionPrice;
      }

      const lineEntries = extractOptionEntriesFromTextBlock(rawText);
      if (lineEntries.length > 0) {
        options.push(...lineEntries);
        const summedPrice = lineEntries.reduce((sum, entry) => sum + (entry.price || 0), 0);
        if (summedPrice > optionPrice) {
          optionPrice = summedPrice;
        }
      }

      const items = container.querySelectorAll('li, dd, dt, button, [role="listitem"], [class*="option"], [class*="Option"]');
      for (const item of items) {
        const entry = normalizePageOptionText(item.textContent || '');
        if (entry) options.push(entry);
      }
    }

    return {
      options: mergeOptionEntries(options),
      optionPrice,
    };
  }

  function extractOptionEntriesFromTextBlock(text) {
    const lines = String(text || '')
      .replace(/\r/g, '\n')
      .split(/\n+/)
      .map((line) => normalizeInlineText(line))
      .filter(Boolean);

    const entries = [];

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const directEntry = normalizePricedOptionLine(line);
      if (directEntry) {
        entries.push(directEntry);
        continue;
      }

      const currentName = normalizePageOptionText(line);
      const nextLine = lines[i + 1] || '';
      const nextPrice = extractWanPrice(nextLine);
      const nextPriceOnly = !!nextLine && !!nextPrice && normalizeInlineText(nextLine.replace(/[\d,\s]+만?원/g, '')) === '';

      if (currentName && nextPriceOnly) {
        entries.push({
          name: currentName.name,
          price: nextPrice,
          source: 'detail-page-lines',
        });
        i += 1;
      }
    }

    return entries;
  }

  function normalizePricedOptionLine(text) {
    const compact = normalizeInlineText(text);
    const price = extractWanPrice(compact);
    if (!price) return null;

    const name = compact.replace(/\+?\s*[\d,]+\s*만?원/g, '').trim();
    const normalized = normalizePageOptionText(name);
    if (!normalized) return null;

    return {
      name: normalized.name,
      price,
      source: 'detail-page-inline',
    };
  }

  function normalizePageOptionText(text) {
    const compact = normalizeInlineText(text);
    if (!compact || compact.length < 2 || compact.length > 42) return null;
    if (/^(이 차만의 옵션|옵션|주요 옵션|선택 옵션|추가 옵션|더보기|접기|닫기)$/i.test(compact)) return null;
    if (!/[가-힣A-Za-z]/.test(compact)) return null;
    if (/(모두보기|자세히보기|자세히 보기|상세보기|설명|안내|펼치기|접기|더보기|선택옵션|패키지선택|옵션선택|옵션설명|바로가기|미리보기|확인)/.test(compact)) return null;

    const price = extractOptionPriceFromText(compact);
    const name = compact.replace(/\+?\s*[\d,]+\s*만?원/g, '').trim();
    if (!name || name.length < 2 || name.length > 32) return null;
    if (/(옵션가|출고가|기본가|잔존가율|시세|가격)/.test(name)) return null;
    if (/(보기|설명|선택|안내|클릭|이동)/.test(name) && name.length > 12) return null;

    return {
      name,
      price,
      source: 'detail-page',
    };
  }

  function extractOptionPriceFromText(text) {
    const compact = normalizeInlineText(text);
    const optionMatch = compact.match(/(옵션가|추가 옵션가|선택 옵션가)[^\d]{0,8}([\d,]+)\s*(만?원)/i);
    if (optionMatch) {
      const raw = Number(optionMatch[2].replace(/,/g, ''));
      return optionMatch[3] === '원' ? Math.round(raw / 10000) : raw;
    }
    return 0;
  }

  function extractWanPrice(text) {
    const compact = normalizeInlineText(text);
    const match = compact.match(/([\d,]+)\s*(만?원)/);
    if (!match) return 0;
    const raw = Number(match[1].replace(/,/g, ''));
    return match[2] === '원' ? Math.round(raw / 10000) : raw;
  }

  function mergeOptionEntries(...lists) {
    const map = new Map();

    for (const list of lists) {
      for (const option of list || []) {
        const name = normalizeInlineText(option?.name || '');
        if (!name) continue;

        const key = name.toLowerCase();
        const existing = map.get(key);
        const nextSources = String(option?.source || '')
          .split(',')
          .map((source) => normalizeInlineText(source))
          .filter(Boolean);
        const next = {
          name,
          price: Number.isFinite(option?.price) ? option.price : 0,
          source: nextSources.join(','),
        };

        if (!existing) {
          map.set(key, next);
        } else {
          const mergedSources = Array.from(new Set(
            `${existing.source || ''},${next.source || ''}`
              .split(',')
              .map((source) => normalizeInlineText(source))
              .filter(Boolean)
          ));
          map.set(key, {
            name: existing.name,
            price: Math.max(existing.price || 0, next.price || 0),
            source: mergedSources.join(','),
          });
        }
      }
    }

    return Array.from(map.values()).sort((a, b) => {
      if ((b.price || 0) !== (a.price || 0)) return (b.price || 0) - (a.price || 0);
      return a.name.localeCompare(b.name, 'ko');
    });
  }

  // ─── 드래그 유틸 ───
  function makeDraggable(el, handle) {
    let isDragging = false, startX, startY, startLeft, startTop;

    handle.addEventListener('mousedown', (e) => {
      if (e.target.tagName === 'BUTTON') return;
      isDragging = true;
      startX = e.clientX;
      startY = e.clientY;
      const rect = el.getBoundingClientRect();
      startLeft = rect.left;
      startTop = rect.top;
      e.preventDefault();
    });

    document.addEventListener('mousemove', (e) => {
      if (!isDragging) return;
      el.style.right = 'auto';
      el.style.left = (startLeft + e.clientX - startX) + 'px';
      el.style.top = (startTop + e.clientY - startY) + 'px';
    });

    document.addEventListener('mouseup', () => { isDragging = false; });
  }

  function getScoredCards() {
    return Array.from(document.querySelectorAll('[data-encar-score-ready="1"]'));
  }

  function applyFilterToCard(card) {
    const result = card?._scoreResult;
    if (!result) return;

    if (minScoreFilter > 0 && result.total < minScoreFilter) {
      card.style.display = 'none';
      card.dataset.encarFiltered = 'true';
      const openDetail = card.querySelector('.encar-inline-detail');
      if (openDetail) openDetail.remove();
      card.querySelectorAll('.encar-inline-grade.is-open').forEach(el => el.classList.remove('is-open'));
      return;
    }

    card.style.display = '';
    delete card.dataset.encarFiltered;
  }

  function applyMinScoreFilterToCards() {
    getScoredCards().forEach(applyFilterToCard);
    updateQuickFilterWidget();
  }

  function getFilterLabel(minScore) {
    return LIST_QUICK_FILTERS.find(item => item.minScore === minScore)?.label || `${minScore}점↑`;
  }

  function setQuickFilter(minScore) {
    minScoreFilter = minScore || 0;
    chrome.storage.local.set({ minScore: minScoreFilter });
    applyMinScoreFilterToCards();
  }

  function updateQuickFilterWidget() {
    const widget = document.getElementById('encar-quick-filter');
    if (!widget) return;

    widget.querySelectorAll('.encar-quick-filter-btn').forEach((btn) => {
      const btnScore = Number(btn.dataset.minScore || 0);
      btn.classList.toggle('is-active', btnScore === minScoreFilter);
    });

    const cards = getScoredCards();
    const visibleCount = cards.filter(card => card.style.display !== 'none').length;
    const status = widget.querySelector('.encar-quick-filter-status');
    if (status) {
      status.textContent = `${getFilterLabel(minScoreFilter)} ${visibleCount} / ${cards.length}대`;
    }
  }

  function createListQuickFilter() {
    const existing = document.getElementById('encar-quick-filter');
    if (existing) {
      updateQuickFilterWidget();
      return existing;
    }

    const widget = document.createElement('div');
    widget.id = 'encar-quick-filter';
    widget.className = 'encar-quick-filter';
    widget.innerHTML = `
      <div class="encar-quick-filter-head">
        <span class="encar-quick-filter-title">빠른 필터</span>
        <span class="encar-quick-filter-hint">드래그</span>
      </div>
      <div class="encar-quick-filter-body">
        ${LIST_QUICK_FILTERS.map(item => `
          <button class="encar-quick-filter-btn" data-min-score="${item.minScore}">${item.label}</button>
        `).join('')}
      </div>
      <div class="encar-quick-filter-status"></div>
    `;

    widget.querySelectorAll('.encar-quick-filter-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        setQuickFilter(Number(btn.dataset.minScore || 0));
      });
    });

    document.body.appendChild(widget);
    makeDraggable(widget, widget.querySelector('.encar-quick-filter-head'));
    updateQuickFilterWidget();
    return widget;
  }

  function findCardTitleElement(card) {
    const candidates = Array.from(card.querySelectorAll('[class*="name"], [class*="title"], h3, h4, strong'));
    return candidates.find((el) => {
      const text = normalizeInlineText(el.textContent || '');
      if (!text || text.length < 4) return false;
      if (/\d{1,3}(,\d{3})*\s*만/.test(text)) return false;
      if (/km|성능기록|무사고|렌트|보증/i.test(text)) return false;
      return true;
    }) || null;
  }

  function getPriceTextCandidates(price) {
    if (!(price > 0)) return [];
    const compact = Number(price).toLocaleString();
    return Array.from(new Set([
      `${compact}만원`,
      `${compact} 만원`,
      `${price}만원`,
      `${price} 만원`,
    ]));
  }

  function findCardPriceElement(card, expectedPrice = 0) {
    const cardRect = card.getBoundingClientRect();
    const expectedTexts = getPriceTextCandidates(expectedPrice);
    const candidates = Array.from(card.querySelectorAll('td, [class*="price"], [class*="Price"], [class*="prc"], [class*="Prc"], strong, em, b, span, div, p'))
      .filter((el) => {
        const text = normalizeInlineText(el.textContent || '');
        const matchesExpected = expectedTexts.length > 0 && expectedTexts.some((value) => text === value || text.includes(value));
        if (!matchesExpected && !/\d{1,3}(,\d{3})*\s*만\s*원/.test(text)) return false;
        if (text.length > 32) return false;

        const hasNestedPrice = Array.from(el.children || []).some((child) => {
          const childText = normalizeInlineText(child.textContent || '');
          return (
            /\d{1,3}(,\d{3})*\s*만\s*원/.test(childText) ||
            (expectedTexts.length > 0 && expectedTexts.some((value) => childText === value || childText.includes(value)))
          );
        });
        if (matchesExpected) return true;
        return !hasNestedPrice || el.children.length === 0;
      });

    if (candidates.length === 0) return null;

    candidates.sort((a, b) => {
      const aText = normalizeInlineText(a.textContent || '');
      const bText = normalizeInlineText(b.textContent || '');
      const aRect = a.getBoundingClientRect();
      const bRect = b.getBoundingClientRect();
      const aExactBonus = expectedTexts.some((value) => aText === value) ? 80 : expectedTexts.some((value) => aText.includes(value)) ? 30 : 0;
      const bExactBonus = expectedTexts.some((value) => bText === value) ? 80 : expectedTexts.some((value) => bText.includes(value)) ? 30 : 0;
      const aClassBonus = /price|amount|cost|금액/i.test(a.className || '') ? 40 : 0;
      const bClassBonus = /price|amount|cost|금액/i.test(b.className || '') ? 40 : 0;
      const aRightBonus = aRect.left > cardRect.left + cardRect.width * 0.55 ? 25 : 0;
      const bRightBonus = bRect.left > cardRect.left + cardRect.width * 0.55 ? 25 : 0;
      const aScore = aExactBonus + aClassBonus + aRightBonus + aRect.left - (aText.length * 6);
      const bScore = bExactBonus + bClassBonus + bRightBonus + bRect.left - (bText.length * 6);
      return bScore - aScore;
    });

    return candidates[0] || null;
  }

  function findScoreScope(card, expectedPrice = 0) {
    let scope = card;
    let fallback = card;

    for (let depth = 0; scope && depth < 12; depth += 1) {
      const priceEl = findCardPriceElement(scope, expectedPrice);
      if (priceEl) {
        fallback = scope;

        const tagName = String(scope.tagName || '').toUpperCase();
        const className = String(scope.className || '');
        if (
          ['TR', 'LI', 'ARTICLE'].includes(tagName) ||
          /row|list|item|card|area|wrap/i.test(className)
        ) {
          return scope;
        }
      }
      scope = scope.parentElement;
    }

    return fallback;
  }

  function findInlineDetailHost(card, titleEl) {
    const host = titleEl?.closest(
      '[class*="info"], [class*="Info"], [class*="content"], [class*="Content"], [class*="desc"], [class*="Desc"], [class*="summary"], [class*="Summary"], [class*="detail"], [class*="Detail"]'
    );
    return host || titleEl?.parentElement || card;
  }

  function closeInlineDetails() {
    document.querySelectorAll('.encar-inline-detail').forEach(el => el.remove());
    document.querySelectorAll('.encar-inline-grade.is-open').forEach(el => el.classList.remove('is-open'));
  }

  function buildInlineDetailHtml(scoreResult, carData) {
    const labels = getScoreLabels();
    const details = getScoreDetails(carData);
    const priceContext = getPriceScoreContext(carData);
    const rows = Object.entries(scoreResult.breakdown).map(([key, score]) => {
      const max = currentWeights[key] || 0;
      const pct = max > 0 ? Math.round((score / max) * 100) : 0;
      const tone = pct >= 80 ? '#49d17d' : pct >= 50 ? '#ffbb3d' : '#ff6d6d';
      return `
        <div class="encar-inline-detail-row">
          <div class="encar-inline-detail-row-top">
            <span class="encar-inline-detail-label">${labels[key] || key}</span>
            <span class="encar-inline-detail-score" style="color:${tone}">${score.toFixed(1)} / ${max}</span>
          </div>
          ${details[key] ? `<div class="encar-inline-detail-text">${escapeHtml(details[key])}</div>` : ''}
        </div>
      `;
    }).join('');

    let summary = '클릭한 카드의 점수 근거를 바로 펼쳐서 비교합니다.';
    if (priceContext.referencePrice > 0) {
      summary = `${priceContext.referenceLabel}의 ${priceContext.pricePercent}% · ${priceContext.tier.label}`;
    }

    return `
      <div class="encar-inline-detail-head">
        <div class="encar-inline-detail-total">
          <strong style="color:${ns.getGradeColor(scoreResult.grade)}">${scoreResult.grade}</strong>
          <span>${scoreResult.total}점</span>
        </div>
        <div class="encar-inline-detail-summary">${escapeHtml(summary)}</div>
      </div>
      ${scoreResult.penalty > 0 ? `<div class="encar-inline-detail-penalty">비공개 항목 감점 -${scoreResult.penalty}점</div>` : ''}
      <div class="encar-inline-detail-list">${rows}</div>
      <div class="encar-inline-detail-actions">
        <button type="button" class="encar-inline-detail-btn" data-action="copy">점수 복사</button>
        <button type="button" class="encar-inline-detail-btn" data-action="ai">AI 분석</button>
        <button type="button" class="encar-inline-detail-btn" data-action="close">닫기</button>
      </div>
    `;
  }

  function toggleInlineDetail(scopeEl, badgeEl, scoreResult, carData) {
    const existing = scopeEl.querySelector('.encar-inline-detail');
    const isSameOpen = !!(existing && badgeEl.classList.contains('is-open'));
    closeInlineDetails();
    hideTooltip();
    hideActionMenu();

    if (isSameOpen) return;

    const detail = document.createElement('div');
    detail.className = 'encar-inline-detail';
    detail.innerHTML = buildInlineDetailHtml(scoreResult, carData);
    detail.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });

    detail.querySelector('[data-action="copy"]')?.addEventListener('click', () => {
      navigator.clipboard.writeText(buildCopyText(scoreResult, carData));
    });
    detail.querySelector('[data-action="ai"]')?.addEventListener('click', () => {
      showAIModal(scoreResult, carData);
    });
    detail.querySelector('[data-action="close"]')?.addEventListener('click', () => {
      detail.remove();
      badgeEl.classList.remove('is-open');
    });

    const titleEl = findCardTitleElement(scopeEl);
    const host = findInlineDetailHost(scopeEl, titleEl);
    if (host && host !== scopeEl && host.parentElement) {
      host.insertAdjacentElement('afterend', detail);
    } else {
      scopeEl.appendChild(detail);
    }
    badgeEl.classList.add('is-open');
  }

  function createInlineGrade(scoreResult, carData, scopeEl, options = {}) {
    const compact = !!options.compact;
    const badge = document.createElement('span');
    badge.className = `encar-inline-grade${compact ? ' encar-inline-grade-compact' : ''}`;
    badge.style.background = ns.getGradeGradient(scoreResult.grade);
    badge.innerHTML = compact
      ? `<span class="encar-inline-grade-letter">${escapeHtml(scoreResult.grade)}</span>`
      : `
        <span class="encar-inline-grade-letter">${escapeHtml(scoreResult.grade)}</span>
        <span class="encar-inline-grade-score">${scoreResult.total}점</span>
      `;
    badge._scoreResult = scoreResult;
    badge._carData = carData;
    badge.addEventListener('mouseenter', (e) => showTooltip(e, scoreResult, carData));
    badge.addEventListener('mouseleave', hideTooltip);
    badge.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      toggleInlineDetail(scopeEl, badge, scoreResult, carData);
    });
    return badge;
  }

  function attachInlineScore(scopeEl, scoreResult, carData) {
    const titleEl = findCardTitleElement(scopeEl);
    const priceEl = findCardPriceElement(scopeEl, carData.price);

    if (priceEl) {
      const badge = createInlineGrade(scoreResult, carData, scopeEl, { compact: true });
      let row = Array.from(priceEl.children || []).find((child) => child.classList?.contains('encar-inline-price-row'));
      if (!row) {
        const rowTag = /^(TD|DIV|P|LI|DD|DT)$/i.test(priceEl.tagName) ? 'div' : 'span';
        row = document.createElement(rowTag);
        row.className = 'encar-inline-price-row';
        const textEl = document.createElement('span');
        textEl.className = 'encar-inline-price-text';
        while (priceEl.firstChild) {
          textEl.appendChild(priceEl.firstChild);
        }
        row.appendChild(textEl);
        priceEl.appendChild(row);
        priceEl.classList.add('encar-inline-price-anchor');
      }

      row.querySelector('.encar-inline-grade')?.remove();
      row.insertBefore(badge, row.firstChild);
      return true;
    }

    if (!titleEl) return false;
    const badge = createInlineGrade(scoreResult, carData, scopeEl);

    let row = titleEl.querySelector('.encar-inline-title-row');
    if (!row) {
      row = document.createElement('span');
      row.className = 'encar-inline-title-row';
      const textEl = document.createElement('span');
      textEl.className = 'encar-inline-title-text';
      while (titleEl.firstChild) {
        textEl.appendChild(titleEl.firstChild);
      }
      row.appendChild(textEl);
      titleEl.appendChild(row);
      titleEl.classList.add('encar-inline-title-anchor');
    }

    row.querySelector('.encar-inline-grade')?.remove();
    row.appendChild(badge);
    return true;
  }

  function clearListInjectedUI() {
    closeInlineDetails();
    const widget = document.getElementById('encar-quick-filter');
    if (widget) widget.remove();
    document.querySelectorAll('.encar-inline-grade').forEach(el => el.remove());
    document.querySelectorAll('.encar-score-badge').forEach(el => el.remove());
  }

  // ============================================================
  //  리스트 페이지 처리
  // ============================================================

  // ─── 카드에서 carId 추출 ───
  function getCarIdFromCard(card) {
    // 카드 자체가 링크인 경우
    if (card.tagName === 'A' && card.href) {
      const match = card.href.match(/\/detail\/(\d+)/);
      if (match) return match[1];
      const qMatch = card.href.match(/carid=(\d+)/i);
      if (qMatch) return qMatch[1];
    }

    // 내부 링크에서 추출
    const link = card.querySelector('a[href*="/detail/"], a[href*="carid="]');
    if (link) {
      const href = link.getAttribute('href') || link.href;
      const detailMatch = href.match(/\/detail\/(\d+)/);
      if (detailMatch) return detailMatch[1];
      const queryMatch = href.match(/carid=(\d+)/i);
      if (queryMatch) return queryMatch[1];
    }

    // data 속성
    const dataId = card.dataset.carId || card.dataset.id || card.dataset.carid;
    if (dataId) return dataId;

    const idEl = card.querySelector('[data-car-id], [data-carid], [data-id]');
    if (idEl) return idEl.dataset.carId || idEl.dataset.carid || idEl.dataset.id;

    const impression = card.getAttribute('data-impression')
      || card.dataset.impression
      || card.querySelector('[data-impression]')?.getAttribute('data-impression');
    if (impression) {
      const impressionId = String(impression).split('|')[0].trim();
      if (/^\d+$/.test(impressionId)) return impressionId;
    }

    return null;
  }

  // ─── 배지 생성 ───
  function createBadge(scoreResult, carData) {
    const badge = document.createElement('div');
    badge.className = 'encar-score-badge';
    badge.style.background = ns.getGradeGradient(scoreResult.grade);

    const gradeEl = document.createElement('span');
    gradeEl.className = 'encar-score-grade';
    gradeEl.textContent = scoreResult.grade;

    const scoreEl = document.createElement('span');
    scoreEl.className = 'encar-score-number';
    scoreEl.textContent = `${scoreResult.total}`;

    badge.appendChild(gradeEl);
    badge.appendChild(scoreEl);

    badge._scoreResult = scoreResult;
    badge._carData = carData;

    badge.addEventListener('mouseenter', (e) => showTooltip(e, scoreResult, carData));
    badge.addEventListener('mouseleave', hideTooltip);
    badge.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      showActionMenu(e, scoreResult, carData);
    });

    return badge;
  }

  function createLoadingBadge() {
    const badge = document.createElement('div');
    badge.className = 'encar-score-badge encar-score-loading';
    const spinner = document.createElement('div');
    spinner.className = 'encar-score-spinner';
    badge.appendChild(spinner);
    return badge;
  }

  function createErrorBadge() {
    const badge = document.createElement('div');
    badge.className = 'encar-score-badge encar-score-error';
    badge.textContent = '?';
    badge.style.fontSize = '20px';
    badge.style.fontWeight = '700';
    return badge;
  }

  // ─── 툴팁 ───
  function showTooltip(e, scoreResult, carData) {
    hideTooltip();
    hideActionMenu();

    tooltip = document.createElement('div');
    tooltip.className = 'encar-score-tooltip';

    const title = carData.title || `${carData.manufacturer} ${carData.model}`;
    const breakdown = scoreResult.breakdown;
    const labels = getScoreLabels();
    const details = getScoreDetails(carData);

    let html = `
      <div class="encar-tooltip-title">${escapeHtml(title)}</div>
      <div class="encar-tooltip-total">
        종합 <strong>${scoreResult.total}점</strong> / 등급 <strong style="color:${ns.getGradeColor(scoreResult.grade)}">${scoreResult.grade}</strong>
      </div>
    `;

    if (scoreResult.penalty > 0) {
      html += `<div style="color:#ff6b6b;font-size:11px;margin-bottom:6px;">비공개 항목 감점: -${scoreResult.penalty}점</div>`;
    }

    html += '<div class="encar-tooltip-divider"></div>';

    for (const [key, score] of Object.entries(breakdown)) {
      const max = currentWeights[key] || 0;
      const pct = max > 0 ? Math.round(score / max * 100) : 0;
      const color = pct >= 80 ? '#4CAF50' : pct >= 50 ? '#FF9800' : '#F44336';
      html += `
        <div class="encar-tooltip-row">
          <span>${labels[key] || key}</span>
          <span style="color:${color}">${score.toFixed(1)} / ${max}</span>
        </div>
      `;
      if (details[key]) {
        html += `<div class="encar-tooltip-detail">${escapeHtml(details[key])}</div>`;
      }
    }

    if (carData.marketPriceData && carData.marketPriceData.median > 0) {
      html += buildPriceMeterHtml(carData.price, carData.marketPriceData);
    }

    tooltip.innerHTML = html;
    document.body.appendChild(tooltip);

    const anchor = e.currentTarget || e.target;
    const rect = anchor.getBoundingClientRect();
    const tooltipRect = tooltip.getBoundingClientRect();
    let left = rect.right + 12;
    let top = rect.top;
    if (left + tooltipRect.width > window.innerWidth) left = rect.left - tooltipRect.width - 12;
    if (top + tooltipRect.height > window.innerHeight) top = window.innerHeight - tooltipRect.height - 10;
    tooltip.style.left = `${Math.max(0, left)}px`;
    tooltip.style.top = `${Math.max(0, top)}px`;
    tooltip.style.display = 'block';
  }

  function hideTooltip() {
    if (tooltip) { tooltip.remove(); tooltip = null; }
  }

  // ─── 시세 비교 SVG 바 ───
  function buildPriceMeterHtml(price, market) {
    const { min, max, median, p25, p75 } = market;
    const range = max - min || 1;
    const scale = (v) => Math.max(0, Math.min(100, ((v - min) / range) * 100));

    const medianX = scale(median);
    const priceX = scale(price);
    const p25X = scale(p25);
    const p75X = scale(p75);

    const diff = price - median;
    const diffText = diff > 0 ? `시세 대비 +${diff}만원` : diff < 0 ? `시세 대비 ${diff}만원` : '시세와 동일';
    const diffColor = diff > 0 ? '#F44336' : diff < 0 ? '#4CAF50' : '#aaa';

    return `
      <div class="encar-price-meter">
        <svg class="encar-price-svg" viewBox="0 0 200 30" xmlns="http://www.w3.org/2000/svg">
          <rect x="0" y="12" width="200" height="6" rx="3" fill="#333"/>
          <rect x="${p25X * 2}" y="12" width="${(p75X - p25X) * 2}" height="6" fill="#555"/>
          <line x1="${medianX * 2}" y1="8" x2="${medianX * 2}" y2="22" stroke="#FFD700" stroke-width="2"/>
          <circle cx="${priceX * 2}" cy="15" r="5" fill="${diffColor}" stroke="#fff" stroke-width="1.5"/>
        </svg>
        <div class="encar-price-meter-labels">
          <span>${min}만</span>
          <span>${max}만</span>
        </div>
        <div class="encar-price-diff-text" style="color:${diffColor}">${diffText}</div>
      </div>
    `;
  }

  // ─── 상세 정보 텍스트 헬퍼 ───
  function getAccidentDetail(data) {
    if (data.insuranceStatus === 'private') return '보험이력 비공개';
    if (data.insuranceStatus === 'unknown') return '보험이력 조회 실패 또는 확인 불가';
    const unavailablePenalty = typeof ns.getUnavailablePeriodPenalty === 'function'
      ? ns.getUnavailablePeriodPenalty(data)
      : 0;
    const unavailableMonths = typeof ns.getUnavailableMonths === 'function'
      ? ns.getUnavailableMonths(data.unavailablePeriods || [])
      : 0;
    if ((data.accidentAmounts || []).length === 0 && !data.myDamageCount && !data.otherDamageCount) {
      if (data.hasUnavailablePeriod) {
        return `무사고 · 보험미가입기간 ${unavailableMonths || '?'}개월 · 감점 -${unavailablePenalty}점`;
      }
      return '무사고';
    }
    const cnt = data.myDamageCount || data.accidentAmounts?.length || 0;
    const amt = data.myDamageAmount || (data.accidentAmounts || []).reduce((a, b) => a + b, 0);
    let text = `내차피해 ${cnt}건 (${Math.round(amt / 10000)}만원)`;
    if (data.otherDamageCount > 0) {
      text += ` / 타차가해 ${data.otherDamageCount}건`;
    }
    if (data.hasUnavailablePeriod) {
      text += ` / 보험미가입기간 ${unavailableMonths || '?'}개월(-${unavailablePenalty}점)`;
    }
    return text;
  }

  function getMileageDetail(data) {
    if (!data.mileage) return '';
    const metrics = getMileageMetrics(data);
    const parts = [`누적 ${data.mileage.toLocaleString()}km`];

    if (metrics.avgAnnualKm) {
      parts.push(`연평균 ${formatCompactKm(Math.round(metrics.avgAnnualKm))}`);
    }
    if (metrics.ratio) {
      parts.push(`예상 대비 ${Math.round(metrics.ratio * 100)}%`);
    }

    return parts.join(' · ');
  }

  function getPriceDetail(data) {
    let text = data.price ? `${formatWan(data.price)}` : '';
    const effectiveOriginPrice = getEffectiveOriginPrice(data);
    const priceContext = getPriceScoreContext(data);

    if (effectiveOriginPrice > 0) {
      text += ` (총 출고가 추정 ${formatWan(effectiveOriginPrice)}, ${Math.round((data.price / effectiveOriginPrice) * 100)}%)`;
    } else if (data.originPrice) {
      text += ` (기본 출고가 ${formatWan(data.originPrice)})`;
    }

    if (priceContext.referencePrice > 0) {
      text += `\n${priceContext.referenceLabel}의 ${priceContext.pricePercent}% · ${priceContext.tier.label}`;
    }
    return text;
  }

  function getInspectionDetail(data) {
    if (data.isInspectionPrivate) return '성능점검 비공개';
    if (data.hasDiagnosis) return `엔카진단 ${data.diagnosisTier}`;
    if (!data.hasInspection) return '성능점검 미등록';
    const parts = [];
    const cleanInspection =
      !data.inspectionExchangeCount &&
      !data.hasReplacement &&
      !data.inspectionSheetMetalCount &&
      !data.hasWelding &&
      !data.hasCorrosion;
    if (!data.hasDiagnosis) {
      parts.push(cleanInspection ? '점검양호 · 엔카진단 미수검' : '엔카진단 미수검');
    }
    if (data.inspectionExchangeCount > 0) parts.push(`교환 ${data.inspectionExchangeCount}개소`);
    else if (data.hasReplacement) parts.push('교환');
    if (data.inspectionSheetMetalCount > 0) parts.push(`판금 ${data.inspectionSheetMetalCount}개소`);
    else if (data.hasWelding) parts.push('판금');
    if (data.hasCorrosion) parts.push('부식');
    return parts.length > 1 ? parts.join(', ') : (parts[0] || '양호');
  }

  function getRentalDetail(data) {
    if (data.hasRentalHistory) return '렌트 이력 있음';
    if (data.hasUsageChange) return '용도변경 이력';
    return '이력 없음';
  }

  function getOwnerDetail(data) {
    return `소유주 변경 ${data.ownerChangeCount || 0}회`;
  }

  function getWarrantyDetail(data) {
    if (!data.warrantyBodyMonth) return '';
    if (data.warrantyExpired) return '보증기간 종료';
    const mileage = data.warrantyBodyMileage
      ? ` / ${Math.round(data.warrantyBodyMileage / 10000)}만km`
      : '';
    return `보증 유효 (${data.warrantyBodyMonth}개월${mileage})`;
  }

  // ─── 액션 메뉴 ───
  function showActionMenu(e, scoreResult, carData) {
    hideActionMenu();
    hideTooltip();

    actionMenu = document.createElement('div');
    actionMenu.className = 'encar-action-menu';

    const copyBtn = document.createElement('button');
    copyBtn.className = 'encar-action-btn';
    copyBtn.textContent = '점수 복사';
    copyBtn.addEventListener('click', () => {
      navigator.clipboard.writeText(buildCopyText(scoreResult, carData));
      hideActionMenu();
    });

    const aiBtn = document.createElement('button');
    aiBtn.className = 'encar-action-btn';
    aiBtn.textContent = 'AI 분석';
    aiBtn.addEventListener('click', () => {
      hideActionMenu();
      showAIModal(scoreResult, carData);
    });

    actionMenu.appendChild(copyBtn);
    actionMenu.appendChild(aiBtn);
    document.body.appendChild(actionMenu);

    const rect = e.target.getBoundingClientRect();
    actionMenu.style.left = `${rect.right + 8}px`;
    actionMenu.style.top = `${rect.top}px`;

    setTimeout(() => {
      document.addEventListener('click', (ev) => {
        if (actionMenu && !actionMenu.contains(ev.target)) hideActionMenu();
      }, { once: true });
    }, 0);
  }

  function hideActionMenu() {
    if (actionMenu) { actionMenu.remove(); actionMenu = null; }
  }

  function buildCopyText(scoreResult, carData) {
    const title = carData.title || `${carData.manufacturer} ${carData.model}`;
    return [
      `[${title}] ${scoreResult.grade}등급 (${scoreResult.total}점)`,
      `가격: ${formatWan(carData.price)} / 주행: ${carData.mileage?.toLocaleString() || '0'}km`,
      `사고: ${getAccidentDetail(carData)} / 소유주변경: ${carData.ownerChangeCount || 0}회`,
      `렌트: ${carData.hasRentalHistory ? '있음' : '없음'}`,
    ].join('\n');
  }

  // ─── AI 분석 모달 ───
  function showAIModal(scoreResult, carData) {
    const overlay = document.createElement('div');
    overlay.className = 'encar-ai-overlay';

    const modal = document.createElement('div');
    modal.className = 'encar-ai-modal';
    const title = carData.title || `${carData.manufacturer} ${carData.model}`;

    modal.innerHTML = `
      <div class="encar-ai-header">
        <span>AI 분석 - ${escapeHtml(title)}</span>
        <div class="encar-ai-header-actions">
          <button class="encar-ai-refresh" title="재분석">&#x21bb;</button>
          <button class="encar-ai-close" title="닫기">&#x2715;</button>
        </div>
      </div>
      <div class="encar-ai-meta">중고차 구매 전문가 AI 분석</div>
      <div class="encar-ai-body">
        <div class="encar-ai-loading">
          <div class="encar-ai-spinner"></div>
          <span>분석 중...</span>
        </div>
      </div>
    `;

    overlay.appendChild(modal);
    document.body.appendChild(overlay);

    modal.querySelector('.encar-ai-close').addEventListener('click', () => overlay.remove());
    overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });

    modal.querySelector('.encar-ai-refresh').addEventListener('click', () => {
      const b = modal.querySelector('.encar-ai-body');
      b.innerHTML = '<div class="encar-ai-loading"><div class="encar-ai-spinner"></div><span>분석 중...</span></div>';
      requestAIAnalysis(carData, b);
    });

    requestAIAnalysis(carData, modal.querySelector('.encar-ai-body'));
  }

  function requestAIAnalysis(carData, bodyEl) {
    const prompt = buildAIPrompt(carData);
    const port = chrome.runtime.connect({ name: 'openai-stream' });

    let textEl = null;
    port.onMessage.addListener((msg) => {
      if (msg.type === 'chunk') {
        if (!textEl) {
          bodyEl.innerHTML = '';
          textEl = document.createElement('div');
          textEl.className = 'encar-ai-text';
          bodyEl.appendChild(textEl);
        }
        textEl.innerHTML = formatMarkdown(textEl.textContent + msg.text);
      } else if (msg.type === 'error') {
        bodyEl.innerHTML = `<div class="encar-ai-error">${escapeHtml(msg.message)}</div>`;
      }
    });

    port.postMessage({ type: 'analyze', prompt });
  }

  function buildAIPrompt(carData) {
    const effectiveOriginPrice = getEffectiveOriginPrice(carData);
    const lines = [
      `차량: ${carData.manufacturer} ${carData.model} ${carData.badgeDetail || carData.badge || ''}`,
      `연식: ${carData.year ? 2000 + carData.year : '정보없음'}년${carData.month ? ` ${carData.month}월` : ''}`,
      `주행거리: ${carData.mileage?.toLocaleString() || '정보없음'}km`,
      `가격: ${carData.price || '정보없음'}만원`,
      `기본 출고가: ${carData.originBasePrice || carData.originPrice || '정보없음'}만원`,
      `총 출고가 추정: ${effectiveOriginPrice || '정보없음'}만원`,
      `연료: ${carData.fuelType || '정보없음'}`,
      `변속기: ${carData.transmission || '정보없음'}`,
      '', `보험 상태: ${carData.insuranceStatus || 'unknown'}`,
      `보험사고: ${(carData.accidentAmounts || []).length}건`,
    ];
    if (carData.accidentAmounts?.length > 0) {
      lines.push(`총 수리비: ${Math.round(carData.accidentAmounts.reduce((a, b) => a + b, 0) / 10000)}만원`);
    }
    if (carData.options?.length) {
      lines.push(`확인된 옵션: ${carData.options.slice(0, 8).map((option) => option.name).join(', ')}`);
      if (carData.optionPrice) {
        lines.push(`확인된 옵션가 추정: ${carData.optionPrice}만원`);
      }
    }
    lines.push(`성능점검: ${carData.hasDiagnosis ? '엔카진단 수검' : carData.hasInspection ? '일반점검' : '미점검'}`);
    lines.push(`렌트이력: ${carData.hasRentalHistory ? '있음' : '없음'}`);
    lines.push(`소유주 변경: ${carData.ownerChangeCount || 0}회`);
    if (carData.marketPriceData) {
      lines.push(`동급매물 시세 중앙값: ${carData.marketPriceData.median}만원 (${carData.marketPriceData.count}대)`);
    }
    return lines.join('\n');
  }

  // ─── 유틸 ───
  function normalizeInlineText(text) {
    return String(text || '').replace(/\s+/g, ' ').trim();
  }

  function formatWan(value) {
    return `${Number(value || 0).toLocaleString()}만원`;
  }

  function formatManUnit(value) {
    return `${Number(value || 0).toLocaleString()}만`;
  }

  function formatCompactKm(value) {
    if (!value) return '0km';
    if (value >= 10000) {
      const manKm = Math.round((value / 10000) * 10) / 10;
      return `${manKm}만km`;
    }
    return `${value.toLocaleString()}km`;
  }

  function getMileageMetrics(data) {
    if (typeof ns.getMileageMetrics === 'function') {
      return ns.getMileageMetrics(data);
    }
    return {
      ageYears: 0,
      avgAnnualKm: 0,
      ratio: 0,
    };
  }

  function getPriceScoreContext(data) {
    if (typeof ns.getPriceScoreContext === 'function') {
      return ns.getPriceScoreContext(data);
    }
    return {
      mode: 'unknown',
      referencePrice: 0,
      referenceLabel: '',
      pricePercent: 0,
      tier: { label: '판단 보류', tone: 'neutral' },
      recommendedPrice: 0,
      upperFairPrice: 0,
    };
  }

  function getEffectiveOriginPrice(data) {
    return data.totalOriginPrice || data.originBasePrice || data.originPrice || 0;
  }

  function getOptionMetrics(carData) {
    const options = Array.isArray(carData?.options) ? carData.options : [];
    const pricedCount = options.filter((option) => (option.price || 0) > 0).length;
    const pageCount = options.filter((option) => String(option.source || '').includes('detail-page')).length;
    const apiCount = options.filter((option) => !String(option.source || '').includes('detail-page')).length;
    const totalCount = options.length;
    const unpricedCount = Math.max(0, totalCount - pricedCount);

    let confidenceLabel = '파싱 기반 추정';
    let confidenceShort = '추정';
    if (pricedCount > 0 && pageCount > 0 && apiCount > 0) {
      confidenceLabel = 'API + 상세페이지 교차 확인';
      confidenceShort = '교차확인';
    } else if (pricedCount > 0 && pageCount > 0) {
      confidenceLabel = '상세페이지 가격 확인';
      confidenceShort = '가격확인';
    } else if (apiCount > 0) {
      confidenceLabel = 'API 응답 기반';
      confidenceShort = 'API기반';
    }

    return {
      totalCount,
      pricedCount,
      unpricedCount,
      pageCount,
      apiCount,
      confidenceLabel,
      confidenceShort,
    };
  }

  function getMaintenanceItems(carData) {
    const metrics = getMileageMetrics(carData);
    const mileage = carData.mileage || 0;
    const ageYears = metrics.ageYears || 0;
    const fuelType = carData.fuelType || '';
    const items = [];

    if (ageYears >= 4 || mileage >= 50000) {
      items.push({
        title: '기본 소모품',
        detail: '엔진오일, 브레이크액, 에어컨필터, 타이어 제조일자부터 확인',
      });
    }
    if (mileage >= 60000) {
      items.push({
        title: '브레이크/하체',
        detail: '브레이크 패드·디스크, 얼라인먼트, 하체 소음 유무 체크 권장',
      });
    }
    if (mileage >= 80000 || ageYears >= 6) {
      items.push({
        title: '냉각/미션 계통',
        detail: '냉각수, 점화계통, 미션오일 교환 이력 확인이 필요',
      });
    }
    if (mileage >= 110000) {
      items.push({
        title: '서스펜션/누유',
        detail: '쇼크업소버, 부싱, 엔진룸 누유 및 하부 부식까지 같이 봐야 함',
      });
    }
    if (/디젤/i.test(fuelType) && mileage >= 70000) {
      items.push({
        title: '디젤 배출계통',
        detail: 'DPF, EGR, 인젝터 관련 경고등과 매연 상태를 점검할 것',
      });
    }
    if (/하이브리드/i.test(fuelType) && ageYears >= 6) {
      items.push({
        title: '하이브리드 계통',
        detail: '구동 배터리 보증, 냉각팬 청결, 모터 개입 진동을 같이 체크',
      });
    }

    return items.slice(0, 4);
  }

  function buildHeroMeta(carData) {
    return [
      carData.year ? `${2000 + carData.year}년` : '',
      carData.month ? `${carData.month}월` : '',
      carData.mileage ? carData.mileage.toLocaleString() + 'km' : '',
    ].filter(Boolean).join(' · ');
  }

  function buildHeroSubline(carData) {
    const parts = [
      carData.badgeDetail || carData.badge || '',
      carData.colorName || '',
      carData.fuelType || '',
    ].filter(Boolean);
    return parts.join(' · ') || '세부 제원 확인 중';
  }

  function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str || '';
    return div.innerHTML;
  }

  function cloneCarData(data) {
    if (!data) return data;
    try {
      return structuredClone(data);
    } catch (_) {
      return JSON.parse(JSON.stringify(data));
    }
  }

  async function getDetailDataWithCache(carId) {
    if (detailDataCache.has(carId)) {
      return cloneCarData(detailDataCache.get(carId));
    }

    if (!pendingDetailRequests.has(carId)) {
      const request = ns.fetchDetailData(carId)
        .then((carData) => {
          detailDataCache.set(carId, carData);
          pendingDetailRequests.delete(carId);
          return carData;
        })
        .catch((err) => {
          pendingDetailRequests.delete(carId);
          throw err;
        });
      pendingDetailRequests.set(carId, request);
    }

    return cloneCarData(await pendingDetailRequests.get(carId));
  }

  function formatMarkdown(text) {
    return text.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>').replace(/\n/g, '<br>');
  }

  // ============================================================
  //  리스트 페이지 - 카드 처리
  // ============================================================

  async function processCard(card) {
    const carId = getCarIdFromCard(card);
    if (!carId || processedCards.has(card)) return;

    processedCards.add(card);

    // 이미지 컨테이너 찾기
    const imgContainer = card.querySelector('[class*="thumb"], [class*="image"], [class*="photo"], [class*="img"], img')?.closest('div') || card;
    if (getComputedStyle(imgContainer).position === 'static') {
      imgContainer.style.position = 'relative';
    }

    const loadingBadge = createLoadingBadge();
    imgContainer.appendChild(loadingBadge);

    try {
      const carData = await getDetailDataWithCache(carId);
      const scoreScope = findScoreScope(card, carData.price);

      // 카드에서 제목 추출
      const titleEl = findCardTitleElement(scoreScope);
      if (titleEl) carData.title = titleEl.textContent.trim();

      const scoreResult = ns.calculateScore(carData, currentWeights, {});
      scoreScope._scoreResult = scoreResult;
      scoreScope._carData = carData;
      scoreScope.dataset.encarScoreReady = '1';
      loadingBadge.remove();

      if (!attachInlineScore(scoreScope, scoreResult, carData)) {
        imgContainer.appendChild(createBadge(scoreResult, carData));
      }
      applyFilterToCard(scoreScope);
      processedCount++;
      updateQuickFilterWidget();
    } catch (err) {
      console.error(`[엔카점수] carId=${carId} 처리 실패:`, err);
      loadingBadge.remove();
      imgContainer.appendChild(createErrorBadge());
    }
  }

  // IntersectionObserver
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) {
        observer.unobserve(entry.target);
        processCard(entry.target);
      }
    }
  }, { rootMargin: '200px' });

  function findAndObserveCards() {
    /*
    // 다양한 엔카 리스트 페이지 선택자
    */
    const selectors = [
      '#sr_photo > li',
      '#sr_special > tr',
      '#sr_normal > tr',
      '#sr_warrant > li',
      'tbody[data-role="list_container"] > tr',
      'ul[data-role="list_container"] > li',
      '[class*="ItemCard_area"]',
      '[class*="item_card"]',
      '[class*="carItem"]',
      '[class*="car_list"] li',
      '.search_result li',
      '#sr_special li',
      '#sr_normal li',
      '[data-car-id]',
      '[data-carid]',
    ];

    const seen = new Set();
    let cards = [];
    for (const selector of selectors) {
      document.querySelectorAll(selector).forEach((card) => {
        if (seen.has(card)) return;
        seen.add(card);
        cards.push(card);
      });
    }

    // fallback: 링크 기반 탐색
    if (cards.length === 0) {
      const links = document.querySelectorAll('a[href*="/detail/"], a[href*="carid="]');
      cards = [];
      for (const a of links) {
        const parent = a.closest('tr, li, article, [class*="row"], [class*="card"], [class*="item"], [class*="Car"]');
        if (parent && !seen.has(parent)) {
          seen.add(parent);
          cards.push(parent);
        }
      }
    }

    for (const card of cards) {
      const carId = getCarIdFromCard(card);
      if (carId && !processedCards.has(card)) {
        observer.observe(card);
      }
    }
  }

  // MutationObserver
  const mutationObserver = new MutationObserver((mutations) => {
    let hasNewNodes = false;
    for (const m of mutations) {
      if (m.addedNodes.length > 0) { hasNewNodes = true; break; }
    }
    if (hasNewNodes) {
      clearTimeout(mutationObserver._debounce);
      mutationObserver._debounce = setTimeout(findAndObserveCards, 500);
    }
  });

  // ─── 메시지 핸들러 ───
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.type === 'GET_STATUS') {
      sendResponse({ isProcessing, processedCount });
      return true;
    }

    if (msg.type === 'RESCAN') {
      // 상세 페이지인 경우
      const panel = document.getElementById('encar-score-panel');
      if (panel) panel.remove();

      processedCards.clear();
      detailDataCache.clear();
      pendingDetailRequests.clear();
      processedCount = 0;
      clearListInjectedUI();
      document.querySelectorAll('[data-encar-filtered]').forEach(el => {
        el.style.display = '';
        delete el.dataset.encarFiltered;
      });
      getScoredCards().forEach((card) => {
        delete card.dataset.encarScoreReady;
        delete card._scoreResult;
        delete card._carData;
      });

      chrome.storage.local.get(['weights', 'minScore'], (result) => {
        if (result.weights) currentWeights = result.weights;
        if (result.minScore) minScoreFilter = result.minScore;

        const pageType = detectPageType();
        if (pageType === 'detail') initDetailPage();
        else {
          createListQuickFilter();
          findAndObserveCards();
        }
      });
      sendResponse({ success: true });
      return true;
    }

    if (msg.type === 'APPLY_FILTER') {
      minScoreFilter = msg.minScore || 0;
      applyMinScoreFilterToCards();
      sendResponse({ success: true });
      return true;
    }
  });

  // ─── 시작 ───
  function init() {
    const pageType = detectPageType();
    console.log(`[엔카 품질 점수] 로드됨 - 페이지 타입: ${pageType}, URL: ${window.location.href}`);

    if (pageType === 'detail') {
      // 상세 페이지: React 렌더링 대기
      const waitForContent = () => {
        const hasContent = document.querySelector('h3, h2, [class*="Title"], [class*="price"], [class*="carName"]');
        if (hasContent) {
          initDetailPage();
        } else {
          setTimeout(waitForContent, 500);
        }
      };
      waitForContent();
    } else if (pageType === 'list') {
      createListQuickFilter();
      findAndObserveCards();
      mutationObserver.observe(document.body, { childList: true, subtree: true });
    } else {
      // unknown 페이지: 차량 링크가 있으면 리스트로 취급
      setTimeout(() => {
        const hasCarLinks = document.querySelector('a[href*="/detail/"], a[href*="carid="]');
        if (hasCarLinks) {
          createListQuickFilter();
          findAndObserveCards();
          mutationObserver.observe(document.body, { childList: true, subtree: true });
        }
      }, 1000);
    }
  }

  // ─── SPA 네비게이션 감지 (URL 변경 시 재초기화) ───
  let lastUrl = window.location.href;
  const urlObserver = new MutationObserver(() => {
    if (window.location.href !== lastUrl) {
      const oldUrl = lastUrl;
      lastUrl = window.location.href;
      console.log(`[엔카점수] URL 변경 감지: ${oldUrl} → ${lastUrl}`);

      // 기존 패널/배지 제거
      const panel = document.getElementById('encar-score-panel');
      if (panel) panel.remove();
      clearListInjectedUI();
      processedCards.clear();
      detailDataCache.clear();
      pendingDetailRequests.clear();
      processedCount = 0;

      // 약간의 딜레이 후 재초기화
      setTimeout(init, 800);
    }
  });
  urlObserver.observe(document.body, { childList: true, subtree: true });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

})(window.EncarScoring = window.EncarScoring || {});
