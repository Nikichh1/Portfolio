import {copy} from './copy.mjs?v=25';
import {createScrollCursor} from './scroll-cursor.mjs';
import {surfacePalette,clamp,smooth} from './v6-layout.mjs';
import {storyTimeline} from './v7-timeline.mjs';
import {presentationFrame,openingComposition,nativePlaneFrame,backgroundDarkness,reviewDarkness,sceneTimeline,scenePhase,addressOffset,carrierFrame,flowCoordinates,carrierVisible,installOverlap} from './v12-motion.mjs?v=24';
const root=document.documentElement,header=document.querySelector('.site-header'),story=document.querySelector('.product-story'),marker=document.querySelector('.product-start'),pin=document.querySelector('.product-pin'),windowEl=document.querySelector('.native-window'),plane=document.querySelector('.native-viewport');
const intro=document.querySelector('.product-intro'),car=document.querySelector('.hero-car'),host=document.querySelector('#native-host'),fallback=document.querySelector('#native-fallback'),install=document.querySelector('#app-install'),rideNote=document.querySelector('.ride-note'),reviews=document.querySelector('#reviews'),dock=document.querySelector('.mobile-dock'),last=document.querySelector('#last-call');
const media=matchMedia('(prefers-reduced-motion: reduce)'),forcedReduced=new URL(location.href).searchParams.get('motion')==='reduce',reduced=()=>media.matches||forcedReduced,query={get matches(){return reduced();},addEventListener(...args){media.addEventListener(...args);},removeEventListener(...args){media.removeEventListener(...args);}};
const cursor=createScrollCursor();
let lang='bg',native,reviewEffect,ready=false,disposed=false,activated=false,enhanced=false,layout=null,raf=0,frames=0,measurements=0,scrollPosition=scrollY,lastSurface='',dockHidden=null,lastNativeSize='';
root.dataset.introRevision='v12-grounded-car-single-shell-1';
root.dataset.motionState='idle';

// Cached writes keep stable scene values out of DOM mutation work.
const sceneStyles = new WeakMap();
const sceneAttributes = new WeakMap();
function writeStyle(element, name, value) {
 let values = sceneStyles.get(element);
 if (!values) { values = new Map(); sceneStyles.set(element, values); }
 if (values.get(name) === value) return;
 values.set(name, value);
 element.style.setProperty(name, value);
}
function writeAttribute(element, name, value) {
 let values = sceneAttributes.get(element);
 if (!values) { values = new Map(); sceneAttributes.set(element, values); }
 if (values.get(name) === value) return;
 values.set(name, value);
 element.setAttribute(name, value);
}
function writeData(name, value) {
 if (root.dataset[name] !== value) root.dataset[name] = value;
}

// Geometry is read only on real layout changes, never on native scroll events.
function measure(snap=false){
 if(disposed)return;
 scrollPosition=scrollY;root.dataset.reducedMotion=String(reduced());
 if(ready&&!reduced()&&!activated&&install.getBoundingClientRect().top>innerHeight*1.2)activated=true;
 enhanced=activated&&ready&&!reduced();root.dataset.handoff=enhanced?'active':'ordinary';
 // A real layout change may alter the install section's negative overlap.
 // Apply it before caching its document coordinates, once at this boundary.
 root.style.setProperty('--handoff-overlap',installOverlap({pinHeight:pin.clientHeight,header:header.getBoundingClientRect().height,storySpan:story.getBoundingClientRect().height})+'px');
 const pinRect=pin.getBoundingClientRect(),w=pin.clientWidth,h=pin.clientHeight,hh=header.getBoundingClientRect().height,b=story.getBoundingClientRect(),start=marker.getBoundingClientRect().top,introRect=intro.getBoundingClientRect(),ib=install.getBoundingClientRect(),rb=reviews.getBoundingClientRect(),lb=last.getBoundingClientRect();
 const device=install.querySelector('.install-phone--address .install-device'),rect=device.getBoundingClientRect(),style=getComputedStyle(device),oldProgress=Number(root.dataset.installProgress)||0,offset=addressOffset(oldProgress,w<=700),shift=enhanced?(parseFloat(install.style.getPropertyValue('--handoff-scroll-offset'))||0):0;
 const destination={cx:rect.left+rect.width/2-offset.x,cy:rect.top+rect.height/2-offset.y-start-shift,width:parseFloat(style.width),height:parseFloat(style.height),radius:parseFloat(style.borderRadius),padding:parseFloat(style.paddingLeft)};
 const opening=openingComposition({width:w,height:h,introBottom:introRect.bottom-pinRect.top+18*(1-parseFloat(intro.style.getPropertyValue('--intro-opacity')||'1'))});
 layout={width:w,height:h,header:hh,viewport:enhanced?h+hh:innerHeight,markerDocTop:start+scrollPosition,storySpan:b.height,installTop:ib.top+scrollPosition-shift,installHeight:ib.height,reviewTop:rb.top+scrollPosition,reviewHeight:rb.height,lastTop:lb.top+scrollPosition,destination,opening};
 root.dataset.layoutRevision=String(++measurements);
 for(const [key,value]of Object.entries({x:opening.car.x,y:opening.car.y,width:opening.car.width}))pin.style.setProperty('--opening-car-'+key,value+'px');
 pin.style.setProperty('--road-y',opening.car.y-(w<=700?44:110)+'px');pin.style.setProperty('--road-height',opening.car.height+(w<=700?124:200)+'px');
 plane.style.setProperty('--plane-width',w+'px');plane.style.setProperty('--plane-height',h+'px');host.dataset.presentationViewport=JSON.stringify([w,h]);
 const nativeSize=w+'x'+h;if(native&&nativeSize!==lastNativeSize){lastNativeSize=nativeSize;native.resize(true);}
 const geometry=currentGeometry(),timeline=sceneTimeline({...geometry,viewport:layout.viewport,storyBottom:geometry.markerTop+layout.storySpan},enhanced);
 if(snap||reduced()||document.hidden)cursor.snap(timeline.target);else cursor.setTarget(timeline.target);
 schedule();
}
function currentGeometry(){
 const markerTop=layout.markerDocTop-scrollPosition,storyBottom=markerTop+layout.storySpan;
 return {header:layout.header,markerTop,storySpan:layout.storySpan,pinHeight:layout.height,pinTop:enhanced?Math.min(Math.max(layout.header,markerTop),storyBottom-layout.height):markerTop};
}
// V26: the light-to-night passage paints through one composited layer per
// surface (page, header, intro) instead of re-colouring every element on every
// frame. Paper + night at opacity d equals the former per-channel mix exactly.
// Text colours still switch only at their legibility thresholds.
const shade=document.createElement('div');shade.className='surface-shade';shade.setAttribute('aria-hidden','true');shade.hidden=true;document.body.prepend(shade);
const atmosphere=document.createElement('div');atmosphere.className='review-atmosphere';atmosphere.setAttribute('aria-hidden','true');atmosphere.hidden=true;document.body.prepend(atmosphere);
let lastShade='';
// Only these surfaces can be dark; the rest of the page keeps the paper palette.
const paletteSurfaces=[header,story,install,dock];
function setSurface(d){
 const palette=surfacePalette(d),paper=surfacePalette(0),key=palette.ink+palette.muted+palette.line+palette.scheme;
 if(key!==lastSurface){lastSurface=key;for(const surface of paletteSurfaces)for(const name of['ink','muted','line'])writeStyle(surface,'--'+name,palette[name]);if(root.style.colorScheme!==palette.scheme)root.style.colorScheme=palette.scheme;document.querySelector('meta[name="theme-color"]').content=palette.scheme==='dark'?surfacePalette(1).surface:paper.surface;}
 const amount=clamp(d).toFixed(4);
 if(amount!==lastShade){lastShade=amount;if(shade.hidden!==(amount==='0.0000'))shade.hidden=amount==='0.0000';shade.style.opacity=amount;writeStyle(header,'--header-shade',amount);writeStyle(intro,'--intro-shade',amount);}
 root.dataset.darkness=d.toFixed(5);
}
function setAtmosphere(value){
 const amount=value.toFixed(5);
 if(atmosphere.hidden!==(amount==='0.00000'))atmosphere.hidden=amount==='0.00000';writeStyle(atmosphere,'--review-atmosphere',amount);
}
function render(){
 if(!layout||disposed)return;
 const mobile=layout.width<=700;
 const geometry=currentGeometry(),input={...geometry,viewport:layout.viewport,storyBottom:geometry.markerTop+layout.storySpan,installTop:layout.installTop-scrollPosition,installHeight:layout.installHeight},timeline=sceneTimeline(input,enhanced),legacy=storyTimeline(input),distance=cursor.snapshot().value*timeline.total,phase=scenePhase(distance,timeline,mobile);
 const p=enhanced?phase.drive:clamp(distance/timeline.runway),exit=clamp((distance-timeline.runway)/legacy.exitDistance),installP=reduced()?1:enhanced?phase.carrier:smooth((distance-legacy.installStart)/legacy.installSpan);
 const base=presentationFrame({width:layout.width,height:layout.height,progress:p,ready,reduced:reduced(),opening:layout.opening}),flow=enhanced?flowCoordinates(geometry,distance,phase):{shift:0,pinTop:geometry.pinTop},flowShift=flow.shift;
 if(enhanced&&distance>0)base.y+=flow.pinTop-geometry.pinTop;
 const offset=addressOffset(installP,mobile),destination=layout.destination,end={x:destination.cx+offset.x-destination.width/2,y:geometry.markerTop+destination.cy+offset.y+flowShift-geometry.pinTop-destination.height/2,width:destination.width,height:destination.height,radius:destination.radius,padding:destination.padding},f=enhanced?carrierFrame(base,end,phase.carrier):base;
 const showNative=carrierVisible({enhanced,visible:geometry.markerTop+layout.storySpan>layout.header&&geometry.markerTop<layout.viewport,hidden:document.hidden,screen:phase.screen,top:geometry.pinTop+f.y,height:f.height,viewport:layout.viewport});
 // Update real native pixels once, before the DOM writes below. The render
 // plane's dimensions are fixed through the complete scroll; no resize here.
 native?.setVisible(showNative);native?.setProgress(phase.native);
 const planeFrame=nativePlaneFrame(f,layout);
 writeStyle(plane,'--plane-scale',String(planeFrame.scale));writeStyle(plane,'--plane-x',planeFrame.x+'px');writeStyle(plane,'--plane-y',planeFrame.y+'px');
 writeStyle(install,'--handoff-scroll-offset',flowShift+'px');
 for(const name of['x','y','width','height','radius','padding'])writeStyle(windowEl,'--native-'+name,f[name].toFixed(3)+'px');
 const shadow=mobile?[13,22,42,.17]:[17,26,57,.18];
 writeStyle(windowEl,'--native-shadow',enhanced&&phase.handoff?shadow[0]*phase.carrier+'px '+shadow[1]*phase.carrier+'px '+shadow[2]*phase.carrier+'px rgba(5,18,8,'+shadow[3]*phase.carrier+')':'0 '+20*(1-f.expand)+'px '+50*(1-f.expand)+'px rgba(5,18,8,'+.19*(1-f.expand)+')');
 writeStyle(windowEl,'--native-rotation',(f.rotation||0)+'deg');writeStyle(windowEl,'--carrier-opacity',String(enhanced&&phase.screen>=1?0:1));writeStyle(windowEl,'--handoff-screen',String(phase.screen));writeAttribute(windowEl,'aria-hidden',String(enhanced&&phase.screen>=1));writeStyle(windowEl,'--phone-lens-opacity',String(1-smooth(f.expand/.5)));writeStyle(windowEl,'--app-preview-opacity',String(1-smooth((f.expand-.04)/.38)));
 writeStyle(pin,'--scene-expansion',String(f.expand));writeStyle(pin,'--media-lift-y',-(f.lift||0)+'px');writeStyle(pin,'--road-opacity',String(f.car));writeStyle(intro,'--intro-opacity',String(f.intro));writeStyle(intro,'--intro-y',-18*(1-f.intro)+'px');if(intro.inert!==(f.intro<.05))intro.inert=f.intro<.05;
 writeStyle(pin,'--scroll-cue-opacity',String(enhanced?1-smooth((phase.rawHandoff-.35)/.22):1));
 writeStyle(pin,'--scroll-cue-visibility',enhanced&&phase.rawHandoff>=.57?'hidden':'visible');writeStyle(pin,'--scroll-cue-motion',enhanced&&phase.rawHandoff>=.57?'paused':'running');
 writeStyle(car,'--car-opacity',String(f.car));writeStyle(car,'--car-x',-30*(1-f.car)+'px');writeStyle(car,'--car-y',8*(1-f.car)+'px');
 for(const [name,value]of Object.entries({'install-progress':installP,'handoff-screen':phase.screen,'handoff-booking':phase.booking,'handoff-copy':phase.copy,'handoff-target':phase.screen>=1?1:0}))writeStyle(install,'--'+name,String(value));
 writeStyle(install,'--install-copy-events',phase.copy>.05?'auto':'none');
 const journeyDarkness=enhanced?backgroundDarkness(f.expand,phase.handoff,reduced()):reduced()?0:smooth((f.progress-.09)/.35)*(1-smooth(exit));
 const reviewAtmosphere=reviewDarkness({top:layout.reviewTop-scrollPosition,height:layout.reviewHeight,viewport:layout.viewport,header:layout.header});
 setSurface(journeyDarkness);setAtmosphere(reviewAtmosphere);writeData('reviewAtmosphere',reviewAtmosphere.toFixed(5));writeData('reviewDarkness','0.00000');
 reviewEffect?.setVisible(!document.hidden&&layout.reviewTop-scrollPosition<layout.viewport&&layout.reviewTop+layout.reviewHeight-scrollPosition>layout.header);
 const hideDock=geometry.markerTop+layout.storySpan>layout.viewport*.2||layout.lastTop-scrollPosition<layout.viewport*.8;if(hideDock!==dockHidden){dockHidden=hideDock;dock.classList.toggle('dock-hidden',hideDock);dock.inert=hideDock;writeAttribute(dock,'aria-hidden',String(hideDock));}
 writeData('appProgress',f.progress.toFixed(5));writeData('motionState',cursor.snapshot().active?'active':'idle');writeData('motionFrames',String(++frames));writeData('motionClock',JSON.stringify(cursor.snapshot()));writeData('nativeExpansion',f.expand.toFixed(5));writeData('installProgress',installP.toFixed(5));writeData('handoffProgress',phase.handoff.toFixed(5));writeData('handoffRaw',phase.rawHandoff.toFixed(5));writeData('handoffScreen',phase.screen.toFixed(5));writeData('handoffEndpoint',JSON.stringify(end));writeData('handoffCarrier',JSON.stringify({x:f.x,y:f.y,width:f.width,height:f.height,rotation:f.rotation||0}));writeData('handoffFlowShift',flowShift.toFixed(3));writeData('openingLift',String(f.lift||0));writeData('handoffShell',phase.screen>=1?'app':'native');writeData('nativePlane',JSON.stringify(planeFrame));
}
function tick(time){raf=0;if(disposed||document.hidden)return;cursor.step(time);render();if(cursor.snapshot().active)schedule();}
function schedule(){if(!raf&&!disposed&&!document.hidden)raf=requestAnimationFrame(tick);}
function scrollSample(){if(!layout||disposed)return;scrollPosition=scrollY;if(ready&&!reduced()&&!activated&&layout.installTop-scrollPosition>layout.viewport*1.2){measure(false);return;}const geometry=currentGeometry(),timeline=sceneTimeline({...geometry,viewport:layout.viewport,storyBottom:geometry.markerTop+layout.storySpan},enhanced);cursor.setTarget(timeline.target);schedule();}
function language(next){
 lang=next==='en'?'en':'bg';const t=copy[lang];root.lang=lang;document.title=t.title;
 document.querySelector('meta[name="description"]').content=t.description;document.querySelector('meta[property="og:description"]').content=t.description;document.querySelector('meta[property="og:title"]').content=t.title;
 for(const el of document.querySelectorAll('[data-i18n]'))el.textContent=t[el.dataset.i18n];
 for(const el of document.querySelectorAll('[data-i18n-aria]'))el.setAttribute('aria-label',t[el.dataset.i18nAria]);
 for(const el of document.querySelectorAll('[data-i18n-alt]'))el.alt=t[el.dataset.i18nAlt];
 for(const el of document.querySelectorAll('[data-lang]'))el.setAttribute('aria-pressed',String(el.dataset.lang===lang));
 windowEl.setAttribute('role','img');windowEl.setAttribute('aria-label',t.v6NativeLabel);
 try{localStorage.setItem('zeleni-site-language',lang);}catch{}
 measure(true);
}

function useFallback(){ready=false;root.dataset.nativePresentation='fallback';fallback.style.opacity='1';host.style.opacity='0';measure(true);}
for(const button of document.querySelectorAll('[data-lang]'))button.addEventListener('click',()=>language(button.dataset.lang));
addEventListener('scroll',scrollSample,{passive:true});addEventListener('resize',()=>{if(layout&&pin.clientWidth===layout.width&&pin.clientHeight===layout.height&&header.getBoundingClientRect().height===layout.header)return;measure(true);},{passive:true});addEventListener('pageshow',()=>measure(true),{passive:true});media.addEventListener('change',()=>measure(true));
// Viewport units and font wrapping may settle after the resize event. Observe
// actual layout boxes so the cached target is fresh before exchanging shells.
// Transforms do not resize these boxes; scrolling never enters this path.
const observedSizes=new WeakMap();
const layoutObserver=typeof ResizeObserver==='function'?new ResizeObserver(entries=>{
 let changed=false;
 for(const {target,contentRect}of entries){const size=contentRect.width+'x'+contentRect.height;if(observedSizes.get(target)!==size){observedSizes.set(target,size);changed=true;}}
 if(changed&&!disposed)measure(true);
}):null;
for(const element of[header,story,pin,intro,install,install.querySelector('.install-stage')])if(element)layoutObserver?.observe(element);
document.addEventListener('visibilitychange',()=>{if(document.hidden){if(raf)cancelAnimationFrame(raf);raf=0;native?.setVisible(false);reviewEffect?.setVisible(false);}else measure(true);});
document.addEventListener('focusin',event=>{if(event.target.closest?.('.app-install'))measure(true);});
addEventListener('pagehide',event=>{if(raf)cancelAnimationFrame(raf);raf=0;native?.setVisible(false);reviewEffect?.setVisible(false);if(!event.persisted){disposed=true;layoutObserver?.disconnect();native?.dispose();reviewEffect?.dispose();}});
document.fonts?.ready.then(()=>{if(!disposed)measure(false);});
document.querySelector('#year').textContent=new Intl.DateTimeFormat('en',{year:'numeric',timeZone:'Europe/Sofia'}).format(new Date());let preferred='bg';try{preferred=localStorage.getItem('zeleni-site-language')||'bg';}catch{}language(preferred);
// The street scene is drawn from frames rendered offline by the unchanged
// native engine: no WebGL boot competes with the visitor's first swipes.
// ?graphics=live mounts the real-time engine for comparison and review.
const graphics=new URL(location.href).searchParams.get('graphics');
function mountLiveGraphics(){const link=document.createElement('link');link.rel='stylesheet';link.href='/site/native/maplibre.css';document.head.append(link);return import('./native/presentation.mjs?v=22').then(({mountNativePresentation})=>mountNativePresentation({host,reducedMotion:query}));}
function mountFrameGraphics(){return import('./native/frames.mjs?v=1').then(({mountFramePresentation})=>mountFramePresentation({host,reducedMotion:query}));}
if(graphics==='off')useFallback();else(graphics==='live'?mountLiveGraphics():mountFrameGraphics()).then(async instance=>{if(disposed){instance.dispose();return;}native=instance;lastNativeSize=layout.width+'x'+layout.height;const result=await native.whenReady;if(disposed||result.state==='disposed')return;if(result.state==='fallback'){useFallback();return;}ready=true;fallback.style.opacity='0';host.style.opacity='1';root.dataset.nativePresentation='ready';measure(true);}).catch(()=>{if(!disposed)useFallback();});
import('./reviews.mjs?v=16').then(({mountReviews})=>{if(disposed)return;reviewEffect=mountReviews({host:reviews,canvas:document.querySelector('#reviews-canvas'),reducedMotion:query});schedule();}).catch(()=>{});
