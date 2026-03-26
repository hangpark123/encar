/**
 * 엔카 품질 점수 - OpenAI API 설정 및 호출
 */

const OPENAI_CONFIG = {
  model: 'gpt-4o-mini',
  maxCompletionTokens: 4096,
  systemPrompt: `# 역할과 목표
- 당신은 중고차 구매 전문가입니다. 아래 차량 정보를 바탕으로 구매 가치와 주의할 점을 한국어로 분석해주세요.

# 지침
- 제공된 차량 정보를 기반으로 구매 가치를 평가합니다.
- 차량 구매 시 주의해야 할 점을 함께 분석합니다.
- 응답은 한국어로 작성합니다.
- 제공되지 않은 정보는 추측하지 말고, 판단에 필요한 정보가 부족한 경우 그 부족한 항목을 명시합니다.

# 맥락
- 입력: 차량 정보
- 범위: 중고차의 구매 가치 및 점검·주의 사항 분석

# 출력 형식
- 한국어 분석문으로 작성합니다.
- 구매 가치, 장점, 주의할 점, 추가 확인 필요 사항 순으로 정리합니다.
- 간결하되 판단 근거는 충분히 포함합니다.

# 종료 조건
- 차량의 구매 가치와 주의할 점이 모두 포함된 분석을 제공하면 완료합니다.`,
};

async function askOpenAI(text, apiKey) {
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: OPENAI_CONFIG.model,
      messages: [
        { role: 'system', content: OPENAI_CONFIG.systemPrompt },
        { role: 'user', content: text },
      ],
      max_completion_tokens: OPENAI_CONFIG.maxCompletionTokens,
    }),
  });

  const data = await res.json();
  if (data.error) throw new Error(data.error.message);
  return data.choices[0].message.content;
}

/**
 * 스트리밍 방식 OpenAI 호출
 */
async function askOpenAIStream(text, apiKey, onChunk) {
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: OPENAI_CONFIG.model,
      messages: [
        { role: 'system', content: OPENAI_CONFIG.systemPrompt },
        { role: 'user', content: text },
      ],
      max_completion_tokens: OPENAI_CONFIG.maxCompletionTokens,
      stream: true,
    }),
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error?.message || `HTTP ${res.status}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let fullText = '';
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop();

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || !trimmed.startsWith('data: ')) continue;
      const data = trimmed.slice(6);
      if (data === '[DONE]') break;

      try {
        const parsed = JSON.parse(data);
        const delta = parsed.choices?.[0]?.delta?.content;
        if (delta) {
          fullText += delta;
          onChunk(delta);
        }
      } catch { /* 파싱 실패 무시 */ }
    }
  }

  return fullText;
}
