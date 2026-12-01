(() => {
  let mode
  try { mode = localStorage.getItem('monet.theme') } catch { /* System is the default. */ }
  const dark = mode === 'dark' || (mode !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches)
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  const themeColor = document.querySelector('meta[name="theme-color"]')
  if (themeColor) themeColor.content = dark ? '#17191b' : '#f0f1f2'
  const statusBar = document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]')
  if (statusBar) statusBar.content = dark ? 'black-translucent' : 'default'
})()
