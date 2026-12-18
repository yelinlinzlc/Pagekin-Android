(async () => {
  const setVal = (el, v) => {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const title = [...document.querySelectorAll('input')].find((i) => i.getAttribute('aria-label') === '章节标题' || i.placeholder === '给这一章起个名字');
  if (title) setVal(title, '雨夜来客');
  const tas = [...document.querySelectorAll('textarea')];
  const goal = tas.find((t) => (t.placeholder || '').includes('主角最想办成什么')) || tas[0];
  if (goal) setVal(goal, '林舟想在渡口找到失踪的账房先生。');
  const conflict = tas.find((t) => (t.placeholder || '').includes('谁挡了路'));
  if (conflict) setVal(conflict, '巡夜人突然封了渡口。');
  await new Promise((r) => setTimeout(r, 400));
  const btn = [...document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '保存此章');
  if (btn) btn.click();
  await new Promise((r) => setTimeout(r, 1500));
  return {
    title: title ? title.value : null,
    body: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 320),
    btns: [...document.querySelectorAll('button')].map((b) => (b.textContent || '').replace(/\s+/g, ' ').trim()).filter(Boolean).slice(6, 26),
    toast: [...document.querySelectorAll('[role="status"], .pi-toast, .toast')].map((n) => (n.textContent || '').trim()).filter(Boolean).slice(0, 4),
  };
})()
