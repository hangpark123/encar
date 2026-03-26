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
  let isProcessing = false;
  let processedCount = 0;
  let currentWeights = { ...DEFAULT_WEIGHTS };
  let minScoreFilter = 0;
  let tooltip = null;
  let actionMenu = null;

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

      // 페이지에서 차량 제목 추출
      const titleEl = document.querySelector(
        'h3[class*="Title"], h2[class*="title"], .car_info_tit, .prod_name, [class*="carName"], [class*="ProductName"]'
      ) || document.querySelector('h3, h2');
      if (titleEl) carData.title = titleEl.textContent.trim();

      // 점수 계산
      const scoreResult = ns.calculateScore(carData, currentWeights, {});

      // 패널 업데이트
      updateDetailPanel(panel, scoreResult, carData);
      isProcessing = false;
    } catch (err) {
      console.error('[엔카점수] 상세 페이지 분석 실패:', err);
      panel.querySelector('.encar-detail-body').innerHTML =
        '<div style="color:#ff6b6b;padding:16px;">분석 중 오류가 발생했습니다.<br>' + escapeHtml(err.message) + '</div>';
      isProcessing = false;
    }
  }

  function createDetailPanel() {
    const panel = document.createElement('div');
    panel.id = 'encar-score-panel';
    panel.innerHTML = `
      <div class="encar-detail-header">
        <span class="encar-detail-header-title">엔카 품질 점수</span>
        <div class="encar-detail-header-actions">
          <button class="encar-detail-toggle" title="접기/펼치기">─</button>
        </div>
      </div>
      <div class="encar-detail-body">
        <div class="encar-detail-loading">
          <div class="encar-ai-spinner"></div>
          <span>분석 중...</span>
        </div>
      </div>
    `;

    // 접기/펼치기
    const toggleBtn = panel.querySelector('.encar-detail-toggle');
    const body = panel.querySelector('.encar-detail-body');
    toggleBtn.addEventListener('click', () => {
      const hidden = body.style.display === 'none';
      body.style.display = hidden ? '' : 'none';
      toggleBtn.textContent = hidden ? '─' : '+';
    });

    // 드래그 이동
    makeDraggable(panel, panel.querySelector('.encar-detail-header'));

    return panel;
  }

  function updateDetailPanel(panel, scoreResult, carData) {
    const body = panel.querySelector('.encar-detail-body');
    const title = carData.title || `${carData.manufacturer} ${carData.model}`;

    const labels = {
      accident: '사고/보험',
      mileage: '주행거리',
      price: '가격',
      inspection: '성능점검',
      rental: '렌트이력',
      ownerChanges: '소유주변경',
    };

    const details = {
      accident: getAccidentDetail(carData),
      mileage: getMileageDetail(carData),
      price: getPriceDetail(carData),
      inspection: getInspectionDetail(carData),
      rental: getRentalDetail(carData),
      ownerChanges: getOwnerDetail(carData),
    };

    let html = `
      <div class="encar-detail-score-header">
        <div class="encar-detail-grade" style="background:${ns.getGradeGradient(scoreResult.grade)}">
          <span class="encar-detail-grade-letter">${scoreResult.grade}</span>
          <span class="encar-detail-grade-score">${scoreResult.total}점</span>
        </div>
        <div class="encar-detail-title">${escapeHtml(title)}</div>
      </div>
    `;

    if (scoreResult.penalty > 0) {
      html += `<div class="encar-detail-penalty">비공개 항목 감점: -${scoreResult.penalty}점</div>`;
    }

    html += '<div class="encar-detail-divider"></div>';

    // 항목별 점수 바
    for (const [key, score] of Object.entries(scoreResult.breakdown)) {
      const max = currentWeights[key] || 0;
      const pct = max > 0 ? Math.round(score / max * 100) : 0;
      const color = pct >= 80 ? '#4CAF50' : pct >= 50 ? '#FF9800' : '#F44336';

      html += `
        <div class="encar-detail-item">
          <div class="encar-detail-item-header">
            <span class="encar-detail-item-label">${labels[key] || key}</span>
            <span class="encar-detail-item-score" style="color:${color}">${score.toFixed(1)} / ${max}</span>
          </div>
          <div class="encar-detail-bar-bg">
            <div class="encar-detail-bar-fill" style="width:${pct}%;background:${color}"></div>
          </div>
          ${details[key] ? `<div class="encar-detail-item-detail">${escapeHtml(details[key])}</div>` : ''}
        </div>
      `;
    }

    // 보증 현황
    const warranty = getWarrantyDetail(carData);
    if (warranty) {
      html += `
        <div class="encar-detail-item">
          <div class="encar-detail-item-header">
            <span class="encar-detail-item-label">보증현황</span>
            <span class="encar-detail-item-score" style="color:${carData.warrantyExpired ? '#F44336' : '#4CAF50'}">${warranty}</span>
          </div>
        </div>
      `;
    }

    // 시세 비교
    if (carData.marketPriceData && carData.marketPriceData.median > 0) {
      html += '<div class="encar-detail-divider"></div>';
      html += buildPriceMeterHtml(carData.price, carData.marketPriceData);
    }

    // AI 분석 버튼
    html += `
      <div class="encar-detail-divider"></div>
      <button class="encar-detail-ai-btn" id="encar-ai-analyze">AI 분석</button>
    `;

    body.innerHTML = html;

    // AI 분석 버튼 이벤트
    body.querySelector('#encar-ai-analyze').addEventListener('click', () => {
      showAIModal(scoreResult, carData);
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

    const labels = {
      accident: '사고/보험', mileage: '주행거리', price: '가격',
      inspection: '성능점검', rental: '렌트이력', ownerChanges: '소유주변경',
    };

    const details = {
      accident: getAccidentDetail(carData), mileage: getMileageDetail(carData),
      price: getPriceDetail(carData), inspection: getInspectionDetail(carData),
      rental: getRentalDetail(carData), ownerChanges: getOwnerDetail(carData),
    };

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

    const rect = e.target.getBoundingClientRect();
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
    if (data.isInsurancePrivate) return '보험이력 비공개';
    if ((data.accidentAmounts || []).length === 0 && !data.myDamageCount) return '무사고';
    const cnt = data.myDamageCount || data.accidentAmounts?.length || 0;
    const amt = data.myDamageAmount || (data.accidentAmounts || []).reduce((a, b) => a + b, 0);
    let text = `내차피해 ${cnt}건 (${Math.round(amt / 10000)}만원)`;
    if (data.otherDamageCount > 0) {
      text += ` / 타차가해 ${data.otherDamageCount}건`;
    }
    if (data.hasUnavailablePeriod) text += ' [미가입기간 있음]';
    return text;
  }

  function getMileageDetail(data) {
    if (!data.mileage) return '';
    return `${data.mileage.toLocaleString()}km`;
  }

  function getPriceDetail(data) {
    let text = data.price ? `${data.price}만원` : '';
    if (data.originPrice) text += ` (신차가 ${data.originPrice}만원, ${Math.round(data.price / data.originPrice * 100)}%)`;
    if (data.marketPriceData && data.marketPriceData.median > 0) {
      text += `\n시세 중앙값 ${data.marketPriceData.median}만원 (${data.marketPriceData.count}대)`;
    }
    return text;
  }

  function getInspectionDetail(data) {
    if (data.isInspectionPrivate) return '성능점검 비공개';
    if (data.hasDiagnosis) return `엔카진단 ${data.diagnosisTier}`;
    if (!data.hasInspection) return '성능점검 미등록';
    const parts = [];
    if (data.inspectionExchangeCount > 0) parts.push(`교환 ${data.inspectionExchangeCount}개소`);
    else if (data.hasReplacement) parts.push('교환');
    if (data.inspectionSheetMetalCount > 0) parts.push(`판금 ${data.inspectionSheetMetalCount}개소`);
    else if (data.hasWelding) parts.push('판금');
    if (data.hasCorrosion) parts.push('부식');
    return parts.length > 0 ? parts.join(', ') : '양호';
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
    return `보증 유효 (${data.warrantyBodyMonth}개월/${(data.warrantyBodyMileage/10000).toFixed(0)}만km)`;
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
      `가격: ${carData.price}만원 / 주행: ${carData.mileage?.toLocaleString()}km`,
      `사고: ${(carData.accidentAmounts || []).length}건 / 소유주변경: ${carData.ownerChangeCount || 0}회`,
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
    const lines = [
      `차량: ${carData.manufacturer} ${carData.model} ${carData.badgeDetail || carData.badge || ''}`,
      `연식: ${carData.year ? 2000 + carData.year : '정보없음'}년${carData.month ? ` ${carData.month}월` : ''}`,
      `주행거리: ${carData.mileage?.toLocaleString() || '정보없음'}km`,
      `가격: ${carData.price || '정보없음'}만원`,
      `신차가: ${carData.originPrice || '정보없음'}만원`,
      `연료: ${carData.fuelType || '정보없음'}`,
      `변속기: ${carData.transmission || '정보없음'}`,
      '', `보험사고: ${(carData.accidentAmounts || []).length}건`,
    ];
    if (carData.accidentAmounts?.length > 0) {
      lines.push(`총 수리비: ${Math.round(carData.accidentAmounts.reduce((a, b) => a + b, 0) / 10000)}만원`);
    }
    lines.push(`보험이력 비공개: ${carData.isInsurancePrivate ? '예' : '아니오'}`);
    lines.push(`성능점검: ${carData.hasDiagnosis ? '엔카진단 수검' : carData.hasInspection ? '일반점검' : '미점검'}`);
    lines.push(`렌트이력: ${carData.hasRentalHistory ? '있음' : '없음'}`);
    lines.push(`소유주 변경: ${carData.ownerChangeCount || 0}회`);
    if (carData.marketPriceData) {
      lines.push(`동급매물 시세 중앙값: ${carData.marketPriceData.median}만원 (${carData.marketPriceData.count}대)`);
    }
    return lines.join('\n');
  }

  // ─── 유틸 ───
  function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str || '';
    return div.innerHTML;
  }

  function formatMarkdown(text) {
    return text.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>').replace(/\n/g, '<br>');
  }

  // ============================================================
  //  리스트 페이지 - 카드 처리
  // ============================================================

  async function processCard(card) {
    const carId = getCarIdFromCard(card);
    if (!carId || processedCards.has(carId)) return;

    processedCards.add(carId);

    // 이미지 컨테이너 찾기
    const imgContainer = card.querySelector('[class*="thumb"], [class*="image"], [class*="photo"], [class*="img"], img')?.closest('div') || card;
    if (getComputedStyle(imgContainer).position === 'static') {
      imgContainer.style.position = 'relative';
    }

    const loadingBadge = createLoadingBadge();
    imgContainer.appendChild(loadingBadge);

    try {
      const carData = await ns.fetchDetailData(carId);

      // 카드에서 제목 추출
      const titleEl = card.querySelector('[class*="name"], [class*="title"], h3, h4, strong');
      if (titleEl) carData.title = titleEl.textContent.trim();

      const scoreResult = ns.calculateScore(carData, currentWeights, {});
      loadingBadge.remove();

      if (minScoreFilter > 0 && scoreResult.total < minScoreFilter) {
        card.style.display = 'none';
        card.dataset.encarFiltered = 'true';
        return;
      }

      imgContainer.appendChild(createBadge(scoreResult, carData));
      processedCount++;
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
    // 다양한 엔카 리스트 페이지 선택자
    const selectors = [
      '[class*="ItemCard_area"]',
      '[class*="item_card"]',
      '[class*="carItem"]',
      '[class*="car_list"] li',
      '.search_result li',
      '#sr_normal li',
      '[data-car-id]',
      '[data-carid]',
    ];

    let cards = [];
    for (const selector of selectors) {
      cards = document.querySelectorAll(selector);
      if (cards.length > 0) break;
    }

    // fallback: 링크 기반 탐색
    if (cards.length === 0) {
      const links = document.querySelectorAll('a[href*="/detail/"], a[href*="carid="]');
      const seen = new Set();
      cards = [];
      for (const a of links) {
        const parent = a.closest('li, article, [class*="card"], [class*="item"], [class*="Car"]');
        if (parent && !seen.has(parent)) {
          seen.add(parent);
          cards.push(parent);
        }
      }
    }

    for (const card of cards) {
      const carId = getCarIdFromCard(card);
      if (carId && !processedCards.has(carId)) {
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
      processedCount = 0;
      document.querySelectorAll('.encar-score-badge').forEach(el => el.remove());
      document.querySelectorAll('[data-encar-filtered]').forEach(el => {
        el.style.display = '';
        delete el.dataset.encarFiltered;
      });

      chrome.storage.local.get(['weights', 'minScore'], (result) => {
        if (result.weights) currentWeights = result.weights;
        if (result.minScore) minScoreFilter = result.minScore;

        const pageType = detectPageType();
        if (pageType === 'detail') initDetailPage();
        else findAndObserveCards();
      });
      sendResponse({ success: true });
      return true;
    }

    if (msg.type === 'APPLY_FILTER') {
      minScoreFilter = msg.minScore || 0;
      document.querySelectorAll('.encar-score-badge').forEach(badge => {
        const result = badge._scoreResult;
        const card = badge.closest('li, article, [class*="card"], [class*="item"], [class*="Car"]');
        if (card && result) {
          if (minScoreFilter > 0 && result.total < minScoreFilter) {
            card.style.display = 'none';
            card.dataset.encarFiltered = 'true';
          } else {
            card.style.display = '';
            delete card.dataset.encarFiltered;
          }
        }
      });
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
      findAndObserveCards();
      mutationObserver.observe(document.body, { childList: true, subtree: true });
    } else {
      // unknown 페이지: 차량 링크가 있으면 리스트로 취급
      setTimeout(() => {
        const hasCarLinks = document.querySelector('a[href*="/detail/"], a[href*="carid="]');
        if (hasCarLinks) {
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
      document.querySelectorAll('.encar-score-badge').forEach(el => el.remove());
      processedCards.clear();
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
