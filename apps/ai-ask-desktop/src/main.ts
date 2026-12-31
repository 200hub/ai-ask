import { mount, unmount } from 'svelte'
import App from './App.svelte'
import { desktopRouter } from './lib/navigation/router.svelte'
import { menuLabels, pageActions } from './lib/utils/context-actions'
import { installContextMenu } from './lib/utils/context-menu'
import './lib/styles/base.css'

const target = document.getElementById('app')
if (!target)
  throw new Error('Root element #app not found')

const stopMenu = installContextMenu(menuLabels, pageActions)
const stopRouting = desktopRouter.start()
const app = mount(App, { target })

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    stopMenu()
    stopRouting()
    void unmount(app)
  })
}

export default app
