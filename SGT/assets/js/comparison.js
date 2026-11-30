import {
  createPointCloudContext, createPointCloudViewport, createPointGeometry,
  disposeContext, loadGeometry, loadPointCloudLibrary,
} from './point-cloud.js?v=8';

const labels = {ours:'SGT (ours)',foundation:'FoundationStereo',waft:'WAFT-Stereo',prompt:'PromptStereo',monsterpp:'MonSter++'};
const byId = id => document.getElementById(id);
const viewers = [];
const panelKeys = ['a', 'b'];
let rendererReady;
let linking = false;
let gallery, currentContext=null, currentIndex=0, sceneToken=0, inputCamera='left';

function syncFrom(source) {
  if (linking || !byId('link-views').checked) return;
  linking = true;
  try {
    for (const viewer of viewers) {
      if (viewer === source) continue;
      viewer.camera.position.copy(source.camera.position);
      viewer.camera.quaternion.copy(source.camera.quaternion);
      viewer.camera.up.copy(source.camera.up);
      viewer.controls.target.copy(source.controls.target);
      viewer.controls.update();
      viewer.requestRender();
    }
  } finally { linking = false; }
}

function createViewer(key) {
  const canvas = byId(`canvas-${key}`), stage = byId(`stage-${key}`), loading = byId(`loading-${key}`);
  const retryDetail = byId(`retry-detail-${key}`);
  const viewport = createPointCloudViewport(canvas, stage, {
    pointSize: Number(byId('point-size').value),
    onReset: () => viewer.reset(),
  });
  const viewer = {key,...viewport,model:null,pointCount:0,tier:null,geometry:null,baseGeometry:null,clampedGeometry:null,depthLimit:Infinity,context:null};
  const { controls, requestRender } = viewport;
  let loadToken = 0;
  viewer.applyDepthClamp=()=>{
    viewer.depthLimit=byId(`depth-limit-${key}`).value==='none'?Infinity:Number(byId(`depth-limit-${key}`).value);
    if(!viewer.baseGeometry) return;
    viewport.clearGeometry();
    if(viewer.clampedGeometry) viewer.clampedGeometry.dispose();
    viewer.clampedGeometry=null;
    let geometry=viewer.baseGeometry;
    if(Number.isFinite(viewer.depthLimit)) {
      const source=geometry.attributes.position.array, rgb=geometry.attributes.color.array;
      let count=0;
      for(let i=2;i<source.length;i+=3) if(source[i]<=viewer.depthLimit) count++;
      const positions=new Float32Array(count*3), colors=new Float32Array(count*3);
      let offset=0;
      for(let i=0;i<source.length;i+=3) {
        if(source[i+2]>viewer.depthLimit) continue;
        for(let c=0;c<3;c++) {positions[offset+c]=source[i+c];colors[offset+c]=rgb[i+c];}
        offset+=3;
      }
      geometry = createPointGeometry(positions, colors);
      viewer.clampedGeometry=geometry;
    }
    viewport.setGeometry(geometry);
    viewer.geometry=geometry;viewer.pointCount=geometry.attributes.position.count;
    requestRender();
  };
  viewer.reset = () => viewport.resetCamera(viewer.context?.metadata?.camera_target_depth_m || 1.15);
  controls.addEventListener('change', () => syncFrom(viewer));
  canvas.addEventListener('webglcontextlost',event => {event.preventDefault();loading.hidden=false;loading.textContent='3D rendering paused. Reload this page to restore the viewer.';});
  viewer.clear = () => {
    loadToken++;
    viewport.clearGeometry();
    if(viewer.clampedGeometry) viewer.clampedGeometry.dispose();
    viewer.clampedGeometry=null;viewer.baseGeometry=null;
    viewer.geometry=null;viewer.pointCount=0;viewer.tier=null;
    retryDetail.hidden = true;
    loading.hidden=false;loading.classList.remove('has-error');loading.textContent='Loading scene…';
    requestRender();
  };
  viewer.load = async (context,model) => {
    const token=++loadToken;
    viewer.context=context;
    viewer.model=model;
    const targetTier=byId(`resolution-${key}`).value;
    viewport.setFarDepth(context.metadata.scene_max_depth_m);
    viewer.tier=null;
    viewer.geometry=null;viewer.pointCount=0;
    viewer.baseGeometry=null;
    retryDetail.hidden = true;
    viewport.clearGeometry();
    loading.hidden=false;
    loading.classList.remove('has-error');
    loading.textContent='Loading point cloud…';
    canvas.setAttribute('aria-label',`${labels[model]} 3D point cloud. Drag or use arrow keys to rotate; scroll or press plus and minus to zoom.`);
    requestRender();
    try {
      const firstTier=context.cache.has(`${model}-${targetTier}`)?targetTier:'preview';
      const geometry=await loadGeometry(context,model,firstTier);
      if (token!==loadToken) return;
      function showGeometry(next,tier) {
        viewer.baseGeometry=next;
        viewer.tier=tier;
        viewer.applyDepthClamp();
      }
      showGeometry(geometry,firstTier);
      loading.hidden=true;
      if(firstTier!==targetTier) {
        // Queue the preview render before requesting the larger buffer.
        await new Promise(resolve=>requestAnimationFrame(resolve));
        if(token!==loadToken) return;
        try {
          const detailed=await loadGeometry(context,model,targetTier);
          if(token===loadToken) showGeometry(detailed,targetTier);
        } catch {
          if(token===loadToken) retryDetail.hidden = false;
        }
      }
    } catch(error) {
      if (token!==loadToken) return;
      loading.classList.add('has-error');
      loading.replaceChildren(document.createTextNode(`${labels[model]} could not load. `));
      const retry=document.createElement('button');retry.type='button';retry.textContent='Retry';
      retry.addEventListener('click',()=>viewer.load(context,model));loading.append(retry);
      console.error(error);
    }
  };
  retryDetail.addEventListener('click', () => viewer.load(viewer.context, viewer.model));
  viewer.reset();
  return viewer;
}

function updateModelDisplay(key, record, model) {
  const label = labels[model];
  const image = byId(`disparity-${key}`);
  image.src = record.images[model];
  image.alt = `${label} disparity`;
  byId(`disparity-label-${key}`).textContent = label;
  byId(`cloud-label-${key}`).textContent = label;
}

function sceneSlug(record) {
  return record.subject.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function sceneFromHash() {
  return new URLSearchParams(location.hash.slice(1)).get('scene');
}

function findSceneIndex(value) {
  return gallery.scenes.findIndex(record => sceneSlug(record) === value || record.number === Number(value));
}

async function selectScene(index, { updateLocation = true } = {}) {
  if(!gallery?.scenes[index]) return;
  const token=++sceneToken;
  currentIndex=index;
  const record=gallery.scenes[index];
  viewers.forEach(viewer=>viewer.clear());
  disposeContext(currentContext);
  const context = createPointCloudContext();
  currentContext=context;
  byId('scene-select').value=String(index);
  const strip=byId('scene-thumbnails'), active=strip.querySelector(`[data-scene="${index}"]`);
  if(active) {
    const target=active.offsetLeft-strip.offsetLeft-strip.clientWidth/2+active.clientWidth/2;
    strip.scrollTo({left:target,behavior:'instant'});
  }
  byId('scene-position').textContent=`${String(index+1).padStart(2,'0')} / ${gallery.scenes.length}`;
  byId('previous-scene').disabled=index===0;
  byId('next-scene').disabled=index===gallery.scenes.length-1;
  byId('scene-title').textContent=record.subject;
  setInputCamera(inputCamera);
  byId('disparity-max').textContent=`${record.display_max_px.toFixed(1)} px`;
  byId('global-error').hidden=true;
  for(const key of panelKeys) {
    const model = byId(`model-${key}`);
    model.disabled = false;
    byId(`resolution-${key}`).disabled=true;
    updateModelDisplay(key, record, model.value);
  }
  for(const button of document.querySelectorAll('[data-scene]')) button.setAttribute('aria-current',Number(button.dataset.scene)===index?'true':'false');
  const linkedScene = sceneFromHash();
  if (updateLocation || findSceneIndex(linkedScene) === index) {
    const hash = `#scene=${sceneSlug(record)}`;
    if (location.hash !== hash) history.replaceState(null, '', hash);
    document.title = `${record.subject} · ${gallery.title}`;
  }
  try {
    const response=await fetch(record.metadata,{signal:context.controller.signal});
    if(!response.ok) throw new Error(`Scene metadata could not load (${response.status})`);
    const metadata=await response.json();
    if(token!==sceneToken) return;
    if(metadata.format!=='depth-grid-f32-v1') throw new Error('Unsupported point-cloud data');
    context.metadata=metadata;
    window.pointCloudViewer.metadata=metadata;
    // Transfer the first views while Three.js and its controls are loading.
    if(!viewers.length) {
      for(const key of panelKeys) {
        loadGeometry(context, byId(`model-${key}`).value, 'preview').catch(()=>{});
      }
    }
    await rendererReady;
    if(token!==sceneToken) return;
    for(const viewer of viewers) {
      viewer.context=context;viewer.reset();
      byId(`resolution-${viewer.key}`).disabled=false;
    }
    await Promise.all(viewers.map(viewer=>viewer.load(context,byId(`model-${viewer.key}`).value)));
  } catch(error) {
    if(token!==sceneToken || error.name==='AbortError') return;
    const notice=byId('global-error');notice.hidden=false;
    notice.replaceChildren(document.createTextNode('This scene could not load. '));
    const button=document.createElement('button');button.type='button';button.textContent='Retry scene';
    button.addEventListener('click',()=>selectScene(index));notice.append(button);
    byId('image-comparison').open = true;
    for(const viewer of viewers) byId(`loading-${viewer.key}`).textContent='Scene unavailable';
    console.error(error);
  }
}

function setInputCamera(side) {
  inputCamera=side;
  const record=gallery.scenes[currentIndex];
  byId('input-image').src=side==='right'?record.right:record.input;
  byId('input-image').alt=`${record.subject} — ${side} camera image`;
  byId('camera-left').setAttribute('aria-pressed',String(side==='left'));
  byId('camera-right').setAttribute('aria-pressed',String(side==='right'));
}

function buildSceneNavigation() {
  const select=byId('scene-select');select.replaceChildren();
  for(const [index,record] of gallery.scenes.entries()) {
    const option=document.createElement('option');option.value=String(index);
    option.textContent=record.subject;select.append(option);
    const button=document.createElement('button');button.type='button';button.dataset.scene=index;
    button.title=record.subject;button.setAttribute('aria-label',record.subject);
    const image=document.createElement('img');image.src=record.thumbnail;image.alt='';image.loading='lazy';image.decoding='async';image.width=93;image.height=53;
    button.append(image);button.addEventListener('click',()=>selectScene(index));
    byId('scene-thumbnails').append(button);
  }
  select.disabled=false;
  select.addEventListener('change',event=>selectScene(Number(event.target.value)));
  byId('previous-scene').addEventListener('click',()=>selectScene(currentIndex-1));
  byId('next-scene').addEventListener('click',()=>selectScene(currentIndex+1));
  byId('camera-left').addEventListener('click',()=>setInputCamera('left'));
  byId('camera-right').addEventListener('click',()=>setInputCamera('right'));
  byId('camera-right').disabled = false;
  window.addEventListener('hashchange',()=>{
    const index=findSceneIndex(sceneFromHash());
    if(index>=0 && index!==currentIndex) selectScene(index, { updateLocation: false });
  });
}

function showCloudError(key, message) {
  const loading = byId(`loading-${key}`);
  loading.classList.add('has-error');
  loading.textContent = message;
  byId(`depth-limit-${key}`).disabled = true;
  document.querySelector(`[data-panel="panel-${key}"]`).disabled = true;
  byId('image-comparison').open = true;
}

async function initializeRenderers() {
  try {
    await loadPointCloudLibrary();
  } catch (error) {
    console.error(error);
    for (const key of panelKeys) showCloudError(key, 'The 3D renderer could not load. Reload the page to try again.');
    return;
  }

  for (const key of panelKeys) {
    try {
      viewers.push(createViewer(key));
    } catch {
      showCloudError(key, 'The point cloud needs WebGL. The input and disparity images are above.');
    }
  }
}

export async function mountComparison(data) {
  gallery = data;
  window.pointCloudViewer={viewers,gallery,metadata:null};
  buildSceneNavigation();
  rendererReady = initializeRenderers();

  for(const key of panelKeys) {
    const model = byId(`model-${key}`);
    function loadCurrentModel() {
      const viewer = viewers.find(item => item.key === key);
      if (currentContext?.metadata && viewer?.context === currentContext) {
        viewer.load(currentContext, model.value);
      }
    }
    model.addEventListener('change', () => {
      updateModelDisplay(key, gallery.scenes[currentIndex], model.value);
      loadCurrentModel();
    });
    byId(`resolution-${key}`).addEventListener('change', loadCurrentModel);
    byId(`depth-limit-${key}`).addEventListener('change', () => viewers.find(viewer => viewer.key === key)?.applyDepthClamp());
  }

  byId('reset-view').addEventListener('click',()=>viewers.forEach(viewer=>viewer.reset()));
  byId('link-views').addEventListener('change',()=>{if(viewers[0])syncFrom(viewers[0]);});
  byId('point-size').addEventListener('input',event=>{
    const size=Number(event.target.value);
    byId('point-size-value').textContent=`${size} px`;
    viewers.forEach(viewer=>{viewer.material.size=size;viewer.requestRender();});
  });
  for(const button of document.querySelectorAll('.fullscreen')) {
    button.addEventListener('click',async()=>{
      try {
        if(document.fullscreenElement)await document.exitFullscreen();
        else await byId(button.dataset.panel).requestFullscreen();
      } catch {byId('global-error').hidden=false;byId('global-error').textContent='Fullscreen is unavailable in this browser. You can still rotate and zoom in the page.';}
    });
  }
  document.addEventListener('fullscreenchange',()=>document.querySelectorAll('.fullscreen').forEach(button=>{
    button.textContent=document.fullscreenElement?.id===button.dataset.panel?'Exit fullscreen':'Expand';
  }));

  const linkedIndex = findSceneIndex(sceneFromHash());
  const defaultIndex = findSceneIndex(gallery.default_scene ?? 100);
  await selectScene(linkedIndex >= 0 ? linkedIndex : Math.max(0, defaultIndex), { updateLocation: false });
}
