(() => {
  const inp = document.querySelector('input');
  if (inp) {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    set.call(inp, '真机ARM64新建');
    inp.dispatchEvent(new Event('input', { bubbles: true }));
  }
  const btn = [...document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '选择');
  if (btn) btn.click();
  return { input: inp ? inp.value : null, clicked: Boolean(btn), vis: document.visibilityState };
})()
