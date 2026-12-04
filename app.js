import {mountViewers} from './motion.js?v=2';
mountViewers();

const video=document.querySelector('#paper-video');
video.addEventListener('play',()=>window.pbhoiViewers?.forEach(viewer=>viewer.pause()));
new IntersectionObserver(entries=>{if(!entries[0].isIntersecting)video.pause();}).observe(video);

const highlight=document.querySelector('#highlight-video');
const playback=document.querySelector('.opening-play');
playback.addEventListener('click',()=>highlight.paused?highlight.play():highlight.pause());
for(const event of ['play','pause'])highlight.addEventListener(event,()=>{
  playback.textContent=highlight.paused?'Play':'Pause';
  playback.setAttribute('aria-label',`${highlight.paused?'Play':'Pause'} highlight video`);
});
new IntersectionObserver(entries=>{if(entries[0].intersectionRatio<0.15)highlight.pause();},{threshold:0.15}).observe(highlight);
