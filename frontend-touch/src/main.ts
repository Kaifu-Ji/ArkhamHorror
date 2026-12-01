import { createApp } from 'vue'
import App from './App.vue'
import './style.css'

createApp(App).mount('#app')
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`)
    .catch((error) => console.error('Touch shell could not be cached', error))
}
