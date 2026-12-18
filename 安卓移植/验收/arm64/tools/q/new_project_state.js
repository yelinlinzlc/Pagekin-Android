(() => {
  const inputs = [...document.querySelectorAll('input')].map((i) => ({ v: i.value, ph: i.placeholder, disabled: i.disabled }));
  const btns = [...document.querySelectorAll('button')]
    .filter((b) => ['选择', '取消', '创建作品', '更换'].includes((b.textContent || '').trim()))
    .map((b) => ({ t: (b.textContent || '').trim(), d: b.disabled }));
  return { inputs, btns, tail: (document.body.innerText || '').replace(/\s+/g, ' ').slice(-240) };
})()
