<script setup lang="ts">
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { login } from '../services/api'

const router = useRouter()
const username = ref('')
const password = ref('')
const errorMessage = ref('')
const isSubmitting = ref(false)

async function submit(): Promise<void> {
  errorMessage.value = ''
  isSubmitting.value = true
  try {
    await login(username.value, password.value)
    const requestedPath = router.currentRoute.value.query.redirect
    const redirectPath = typeof requestedPath === 'string' && requestedPath.startsWith('/') ? requestedPath : '/dashboard'
    await router.push(redirectPath)
  } catch {
    errorMessage.value = '用户名或密码错误，或后端暂不可用。'
  } finally {
    isSubmitting.value = false
  }
}
</script>

<template>
  <main class="login-page">
    <section class="login-panel">
      <div class="login-brand">
        <span class="brand-mark" aria-hidden="true"><i /><i /><i /><i /><i /></span>
        <span class="brand-name">MC Manager<small>JAVA EDITION</small></span>
      </div>
      <p class="eyebrow">服务器管理控制台</p>
      <h1>登录管理面板</h1>
      <p class="muted">使用管理员或只读账号继续。</p>
      <form class="login-form" @submit.prevent="submit">
        <label>
          用户名
          <input v-model="username" autocomplete="username" placeholder="请输入用户名" required autofocus />
        </label>
        <label>
          密码
          <input v-model="password" type="password" autocomplete="current-password" placeholder="请输入密码" required />
        </label>
        <p v-if="errorMessage" class="form-error">{{ errorMessage }}</p>
        <button class="primary-button" type="submit" :disabled="isSubmitting">{{ isSubmitting ? '登录中…' : '登录' }}</button>
      </form>
      <p class="stage-note">管理员账号由初始化配置或管理员在面板内创建。</p>
    </section>
  </main>
</template>
