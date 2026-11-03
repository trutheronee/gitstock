// 案例详情页交互：数字人形象 + 文字对话（后端转发 DeepSeek）

const DH_PROMPT =
  '1960年代中国石油工人老厂长写实肖像，身穿旧式深蓝工装，头戴安全帽，' +
  '面容沧桑目光坚毅，半身像，博物馆展陈暖光，背景深沉，胶片质感，高清';

const state = {
  history: [],
  pending: false
};

function initDigitalHuman() {
  const img = document.getElementById('dh-image');
  const fallback = document.querySelector('.dh__fallback');
  if (!img) return;

  img.src =
    'https://trae-api-cn.mchost.guru/api/ide/v1/tool_text_to_image?prompt=' +
    encodeURIComponent(DH_PROMPT) +
    '&image_size=portrait_4_3';

  img.addEventListener('error', () => {
    img.style.display = 'none';
    if (fallback) fallback.style.display = 'flex';
  });
}

function scrollToBottom(body) {
  body.scrollTop = body.scrollHeight;
}

function addMessage(body, text, type) {
  const el = document.createElement('div');
  el.className = 'msg msg--' + type;
  const p = document.createElement('p');
  p.textContent = text;
  el.appendChild(p);
  body.appendChild(el);
  scrollToBottom(body);
  return el;
}

function addTyping(body) {
  return addMessage(body, '老厂长正在回忆…', 'bot msg--typing');
}

async function ask(question, ui) {
  const { body, input, sendBtn, chips } = ui;
  if (state.pending || !question.trim()) return;

  state.pending = true;
  sendBtn.disabled = true;
  if (input) input.value = '';
  if (chips) chips.style.display = 'none';

  addMessage(body, question.trim(), 'user');
  const typing = addTyping(body);

  try {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: question.trim(),
        history: state.history.slice(-8)
      })
    });

    const data = await res.json().catch(() => ({}));
    typing.remove();

    if (!res.ok) {
      const code = data.error || 'HTTP_' + res.status;
      if (code === 'MISSING_KEY') {
        addMessage(body, '后端还没有配置 DEEPSEEK_API_KEY，暂时无法回答。', 'bot msg--error');
      } else if (code === 'UPSTREAM_BUSY') {
        addMessage(body, '这会儿提问的人太多，稍等一会儿再问我吧。', 'bot msg--error');
      } else {
        addMessage(body, '对话服务暂时不可用（' + code + '），请稍后再试。', 'bot msg--error');
      }
      return;
    }

    const reply = (data.reply || '').toString().trim() || '……';
    addMessage(body, reply, 'bot');
    state.history.push({ role: 'user', content: question.trim() });
    state.history.push({ role: 'assistant', content: reply });
  } catch (err) {
    typing.remove();
    addMessage(
      body,
      '连不上对话服务。请用 node server.js 启动，而不是直接双击打开页面。',
      'bot msg--error'
    );
  } finally {
    state.pending = false;
    sendBtn.disabled = false;
    if (input) input.focus();
  }
}

function initChat() {
  const form = document.getElementById('chat-form');
  const input = document.getElementById('chat-input');
  const sendBtn = document.getElementById('chat-send');
  const body = document.getElementById('chat-body');
  const chips = document.getElementById('chat-chips');
  if (!form || !input || !body) return;

  const ui = { body, input, sendBtn, chips };

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    ask(input.value, ui);
  });

  if (chips) {
    chips.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-q]');
      if (!btn) return;
      ask(btn.dataset.q, ui);
    });
  }
}

document.addEventListener('DOMContentLoaded', () => {
  initDigitalHuman();
  initChat();
});
