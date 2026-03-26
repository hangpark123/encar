/**
 * 엔카 품질 점수 - 백그라운드 서비스 워커
 */

importScripts('constants.js', 'openai.js');

// ─── 설치 시 기본값 초기화 ───
chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.get(['weights', 'minScore'], (result) => {
    if (!result.weights) {
      chrome.storage.local.set({ weights: DEFAULT_WEIGHTS });
    }
    if (result.minScore === undefined) {
      chrome.storage.local.set({ minScore: 0 });
    }
  });
});

// ─── OpenAI 스트리밍 포트 연결 ───
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'openai-stream') return;

  port.onMessage.addListener(async (msg) => {
    if (msg.type !== 'analyze') return;

    // API 키 확인
    const { openaiApiKey } = await chrome.storage.local.get('openaiApiKey');
    if (!openaiApiKey) {
      port.postMessage({ type: 'error', message: 'OpenAI API 키가 설정되지 않았습니다. 팝업에서 API 키를 입력해주세요.' });
      return;
    }

    try {
      await askOpenAIStream(msg.prompt, openaiApiKey, (chunk) => {
        port.postMessage({ type: 'chunk', text: chunk });
      });
      port.postMessage({ type: 'done' });
    } catch (err) {
      port.postMessage({ type: 'error', message: err.message || 'AI 분석 중 오류가 발생했습니다.' });
    }
  });
});

// ─── 탭 아이콘 관리 ───
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === 'complete' && tab.url?.includes('car.encar.com/list')) {
    chrome.action.setIcon({
      tabId,
      path: {
        16: 'icons/icon16.png',
        48: 'icons/icon48.png',
        128: 'icons/icon128.png',
      },
    });
  }
});
