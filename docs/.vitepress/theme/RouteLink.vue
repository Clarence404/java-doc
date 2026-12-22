<script setup lang="ts">
// 站内链接：组件里写 <RouteLink to="/java/1_advanced#xx">，渲染成带站点前缀（/java-doc/）的 <a>
// VitePress 会拦截站内 <a> 的点击做无刷新跳转，所以普通 <a> 就够用，不需要路由组件
import {computed} from 'vue';
import {withBase} from 'vitepress';

const props = defineProps<{to: string}>();
const href = computed(() => (/^(https?:)?\/\//.test(props.to) ? props.to : withBase(props.to)));
</script>

<template>
  <a :href="href"><slot /></a>
</template>
