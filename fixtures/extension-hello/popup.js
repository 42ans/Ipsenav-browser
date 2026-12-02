// 扩展页（popup）测试：确认页面能加载、脚本能跑、按钮可点。
document.body.dataset.popup = 'ready';
document.getElementById('popup-btn').addEventListener('click', () => {
  document.body.dataset.clicked = '1';
});
