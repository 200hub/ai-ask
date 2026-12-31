// 网页会异步渲染和切换语言。只添加一个可撤销的样式表，不读取或重写输入、译文及登录弹窗。
function applyTranslationLayout(focused) {
  const id = 'ai-ask-translation-focus'
  const existing = document.querySelector(`style#${id}`)
  if (!focused) {
    existing?.remove()
    return
  }
  if (!document.head || existing)
    return

  const { origin, pathname } = location
  let css
  if (origin === 'https://translate.google.com' && pathname === '/') {
    css = `
      header#gb, .T4LgNb > .VjFXz, .hgbeOc:has(nav.U0xwnf),
      .MOkH4e > nav.VlPnLc, .MOkH4e > .BdXKac, .GR2kEe { display: none !important; }
    `
  }
  else if (origin === 'https://www.deepl.com' && /^\/(?:[a-z-]+\/)?translator\/?$/i.test(pathname)) {
    css = `
      /* 原网页曾展开时仍会保留顶栏测量值，语言选择条会遮住第一行。 */
      [data-testid="translator"] { --page-header-height: 0px !important; }
      .Layout .__topbar, .__content > .__footer,
      .__content-padding nav:has(+ [data-testid="translator"]),
      [data-testid="translator"] [class*="hide-marketing-home-experience"] {
        display: none !important;
      }
    `
  }
  else if (origin === 'https://fanyi.youdao.com' && pathname === '/') {
    css = `
      .wap-home:has(.text-content) .top-banner-outer-container,
      .wap-home:has(.text-content) .header-outer-container { display: none !important; }
      .wap-home .web-frame-inner-container:has(.text-content) { margin-top: 0 !important; }
    `
  }
  else if (origin === 'https://fanyi.baidu.com' && pathname === '/m/trans') {
    css = `
      #indexRoot > [class*="History__historyWrap"] { display: none !important; }
      #indexRoot { background-image: none !important; }
    `
  }
  else if (['https://www.bing.com', 'https://cn.bing.com'].includes(origin) && /^\/translator\/?$/i.test(pathname)) {
    css = `
      #theader, #tta_phrasebook, #bpage > footer { display: none !important; }
      #bpage > div:has(> div > #theader) { display: none !important; }
    `
  }
  if (css) {
    const style = document.createElement('style')
    style.id = id
    style.textContent = css
    document.head.append(style)
  }
}
