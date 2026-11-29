const el = selector => document.querySelector(selector);
const form = el('form');
const prompt = el('#prompt');
const storageKey = 'northstar-development-chats-v1';
let chats = [];
try { chats = JSON.parse(localStorage.getItem(storageKey) || '[]'); } catch {}
let current = chats[0];
let running;
function newChat() {
  current = {id: crypto.randomUUID(), title: 'New chat', messages: [], draft: ''};
  chats.unshift(current);
  render();
  prompt.focus();
}
function save() {
  try { localStorage.setItem(storageKey, JSON.stringify(chats.filter(chat => chat.messages.length))); } catch {}
}
function append(text, role) {
  const item = document.createElement('pre');
  item.className = role;
  item.textContent = text;
  const log = el('section');
  log.append(item);
  log.scrollTop = log.scrollHeight;
}
function render() {
  el('h1').textContent = current.title;
  el('nav').replaceChildren(...chats.map(chat => {
    const button = document.createElement('button');
    button.textContent = chat.title;
    button.title = chat.title;
    button.setAttribute('aria-current', String(chat === current));
    button.setAttribute('aria-busy', String(chat === running));
    button.onclick = () => { current = chat; render(); };
    return button;
  }));
  el('section').replaceChildren();
  current.messages.forEach(item => append(item.text, item.role));
  prompt.value = current.draft || '';
  el('#send').disabled = !!running;
}
function record(chat, text, role) {
  chat.messages.push({text, role});
  if (chat === current) append(text, role);
  save();
}
prompt.oninput = () => { current.draft = prompt.value; };
el('#new').onclick = () => { if (current.messages.length) newChat(); else prompt.focus(); };
if (current) render(); else newChat();
window.development.models().then(models => {
  for (const model of models) el('#models').append(new Option(model, model));
}).catch(() => {});
window.development.onOutput(text => { if (running) record(running, text, 'assistant'); });
prompt.onkeydown = event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    if (!running) form.requestSubmit();
  }
};
form.onsubmit = async event => {
  event.preventDefault();
  const text = prompt.value.trim();
  if (!text || running) return;
  const chat = current;
  running = chat;
  if (!chat.messages.length) chat.title = text.split('\n')[0].slice(0, 72);
  chat.draft = '';
  record(chat, text, 'user');
  render();
  try {
    chat.thread = await window.development.run({prompt:text, thread:chat.thread || '', model:el('#model').value.trim(),
      effort:el('#effort').value, access:el('#access').value, web:el('#web').checked});
    save();
  } catch (error) { record(chat, error.message, 'assistant'); }
  finally { running = null; render(); }
};
