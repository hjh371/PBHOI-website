import {mountViewers} from './motion.js?v=2';
mountViewers();

const video=document.querySelector('#paper-video');
video.addEventListener('play',()=>window.pbhoiViewers?.forEach(viewer=>viewer.pause()));
new IntersectionObserver(entries=>{if(!entries[0].isIntersecting)video.pause();}).observe(video);
