import { mount } from 'svelte'
import './app.css'

const target = document.getElementById('app')!
if (location.hash === '#widget-task') {
  document.documentElement.style.background = 'transparent'
  void import('./lib/WidgetWindow.svelte').then(({ default: WidgetWindow }) => mount(WidgetWindow, { target }))
}
else {
  void import('./App.svelte').then(({ default: App }) => mount(App, { target }))
}
