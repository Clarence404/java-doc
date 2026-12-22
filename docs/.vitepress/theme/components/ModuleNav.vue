<script setup>
// 模块总览页的导航卡片：与侧边栏同一棵树（分组、顺序一致），说明取各文章 frontmatter 的 description。
// 用法：在 <dir>/0_overview.md 中写 <ModuleNav />（默认取当前页所在模块，也可传 dir="jvm"）
import {computed} from 'vue';
import {useData} from 'vitepress';
import navData from 'virtual:site-data/module-nav';
import RouteLink from '../RouteLink.vue';

const props = defineProps({dir: {type: String, default: ''}});
const {page} = useData();
const dir = computed(() => props.dir || page.value.relativePath.split('/')[0]);

// description 中允许 [文字](/站内路径) 形式的链接
const LINK = /\[([^\]]+)\]\(([^)\s]+)\)/g;
const parts = (text) => {
    const out = [];
    let last = 0;
    for (const m of (text ?? '').matchAll(LINK)) {
        if (m.index > last) out.push({text: text.slice(last, m.index)});
        out.push({text: m[1], link: m[2]});
        last = m.index + m[0].length;
    }
    if (last < (text ?? '').length) out.push({text: text.slice(last)});
    return out;
};

// 拍平成「分组标题 + 卡片」序列；分组之后的独立条目（附录、题单）单独起一段「其他」，避免看起来属于上一组
const rows = computed(() => {
    const out = [];
    const self = `/${dir.value}/0_overview`;
    const walk = (items, prefix) => {
        let afterGroup = false;
        for (const it of items) {
            if (it.children) {
                const label = prefix ? `${prefix} · ${it.text}` : it.text;
                out.push({type: 'group', text: label});
                walk(it.children, label);
                afterGroup = true;
            } else if (it.link !== self) {
                if (afterGroup) {
                    out.push({type: 'group', text: prefix ? `${prefix} · 其他` : '其他'});
                    afterGroup = false;
                }
                out.push({type: 'item', ...it, parts: parts(it.description)});
            }
        }
    };
    walk(navData[dir.value] ?? [], '');
    return out;
});
</script>

<template>
  <div class="module-nav">
    <template v-for="(r, i) in rows" :key="i">
      <div v-if="r.type === 'group'" class="module-nav-group">{{ r.text }}</div>
      <div v-else class="module-nav-card">
        <RouteLink class="module-nav-title" :to="r.link">{{ r.text }}</RouteLink>
        <span class="module-nav-desc">
          <template v-for="(p, j) in r.parts" :key="j">
            <RouteLink v-if="p.link" :to="p.link">{{ p.text }}</RouteLink>
            <template v-else>{{ p.text }}</template>
          </template>
        </span>
        <!-- 面试题解的答案页：列出对应的模块题单（由 site.js 各模块的 interview 字段反推） -->
        <span v-if="r.lists" class="module-nav-lists">
          题单：<template v-for="(l, k) in r.lists" :key="l.link"><template v-if="k"> / </template><RouteLink :to="l.link">{{ l.text }}</RouteLink></template>
        </span>
      </div>
    </template>
  </div>
</template>

<style scoped>
.module-nav {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 12px;
  margin: 16px 0;
}
.module-nav-group {
  grid-column: 1 / -1;
  margin-top: 12px;
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--vp-c-text-2);
}
.module-nav-card {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 14px 16px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 10px;
  background: var(--vp-c-bg-soft);
  transition: border-color 0.2s, transform 0.2s;
}
.module-nav-card:hover {
  border-color: var(--vp-c-brand-1);
  transform: translateY(-1px);
}
/* 整张卡片可点：标题链接的点击区域铺满卡片，说明与题单里的链接浮在它上面仍可单独点 */
.module-nav-title {
  font-weight: 600;
  color: var(--vp-c-text-1) !important;
  text-decoration: none !important;
}
.module-nav-title::after {
  content: '';
  position: absolute;
  inset: 0;
}
.module-nav-desc,
.module-nav-lists {
  position: relative;
  font-size: 13px;
  line-height: 1.6;
  color: var(--vp-c-text-2);
}
.module-nav-desc a,
.module-nav-lists a {
  position: relative;
  z-index: 1;
}
</style>
