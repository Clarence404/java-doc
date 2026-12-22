// 站点主题：在 VitePress 默认主题上注册站点组件，并在正文之后插入「本篇相关面试题」
import DefaultTheme from 'vitepress/theme';
import {h} from 'vue';
import type {Theme} from 'vitepress';
import ModuleNav from './components/ModuleNav.vue';
import InterviewList from './components/InterviewList.vue';
import LearningRoutes from './components/LearningRoutes.vue';
import VersionBaseline from './components/VersionBaseline.vue';
import RelatedQuestions from './components/RelatedQuestions.vue';
import HomeEditorial from './components/home/HomeEditorial.vue';
import './custom.css';

export default {
    extends: DefaultTheme,
    // 文章末尾的「本篇相关面试题」放在 doc-after 插槽，文章本身不用改（没有相关题目的页面不显示）
    Layout: () => h(DefaultTheme.Layout, null, {'doc-after': () => h(RelatedQuestions)}),
    enhanceApp({app}) {
        // 总览页导航表：<ModuleNav />
        app.component('ModuleNav', ModuleNav);
        // 题单：<InterviewList page="15_mq" />，由答案页自动生成
        app.component('InterviewList', InterviewList);
        // 学习路线：<LearningRoutes />，由 site.js 的 ROUTES 生成
        app.component('LearningRoutes', LearningRoutes);
        // 版本基线速查：<VersionBaseline />，由 site.js 的 BASELINE 生成
        app.component('VersionBaseline', VersionBaseline);
        // 首页：docs/index.md 里写 <HomeEditorial />
        app.component('HomeEditorial', HomeEditorial);
    },
} satisfies Theme;
