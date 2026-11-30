let THREE, OrbitControls, library;

export function loadPointCloudLibrary() {
  library ??= Promise.all([
    import('three'),
    import('../vendor/OrbitControls.js'),
  ]).then(([three, controls]) => {
    THREE = three;
    OrbitControls = controls.OrbitControls;
  });
  return library;
}

export function createPointCloudContext() {
  return { cache: new Map(), colorCache: new Map(), controller: new AbortController(), metadata: null };
}

export function createPointGeometry(positions, colors) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.computeBoundingSphere();
  return geometry;
}

const linear = new Float32Array(256);
for (let i=0;i<256;i++) {
  const value=i/255;
  linear[i]=value<=.04045?value/12.92:Math.pow((value+.055)/1.055,2.4);
}

async function fetchBuffer(url,signal) {
  const response=await fetch(url,{signal});
  if(!response.ok) throw new Error(`Point-cloud request failed (${response.status})`);
  const buffer=await response.arrayBuffer();
  const bytes=new Uint8Array(buffer);
  // Static hosts may serve .gz literally or decode Content-Encoding themselves.
  if(bytes[0]===0x1f && bytes[1]===0x8b) {
    if(!('DecompressionStream' in window)) throw new Error('This browser cannot decompress point clouds. Please use a current browser.');
    return new Response(new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  }
  return buffer;
}

async function loadColors(context,tier) {
  const {colorCache,metadata,controller}=context;
  if(!colorCache.has(tier)) {
    colorCache.set(tier,fetchBuffer(metadata.tiers[tier].colors,controller.signal).catch(error=>{colorCache.delete(tier);throw error;}));
  }
  return colorCache.get(tier);
}

export async function loadGeometry(context,model,tier) {
  const {cache,metadata,controller}=context;
  const key=`${model}-${tier}`;
  if (cache.has(key)) return cache.get(key);
  const promise = (async () => {
    const settings=metadata.tiers[tier], modelSettings=metadata.models[model].tiers[tier];
    const [buffer,colorBuffer]=await Promise.all([
      fetchBuffer(modelSettings.depth,controller.signal),
      loadColors(context,tier),
      loadPointCloudLibrary(),
    ]);
    if(controller.signal.aborted) throw new DOMException('Scene changed','AbortError');
    const depth=new Float32Array(buffer), rgb=new Uint8Array(colorBuffer);
    if(depth.length!==settings.width*settings.height || rgb.length!==depth.length*3) throw new Error('Incomplete point-cloud file');
    const positions=new Float32Array(modelSettings.points*3), colors=new Float32Array(modelSettings.points*3);
    const [[fx,,cx],[,fy,cy]]=metadata.K;
    let point=0;
    for(let i=0;i<depth.length;i++) {
      if(!depth[i]) continue;
      const z=depth[i]*metadata.depth_step_m, offset=point*3;
      positions[offset]=((i%settings.width)*settings.stride-cx)*z/fx;
      positions[offset+1]=(Math.floor(i/settings.width)*settings.stride-cy)*z/fy;
      positions[offset+2]=z;
      for(let c=0;c<3;c++) colors[offset+c]=linear[rgb[i*3+c]];
      point++;
    }
    if(point!==modelSettings.points) throw new Error('Point count mismatch');
    return createPointGeometry(positions, colors);
  })();
  cache.set(key,promise);
  try { return await promise; } catch (error) {cache.delete(key);throw error;}
}

export function disposeContext(context) {
  if(!context) return;
  context.controller.abort();
  for(const promise of context.cache.values()) promise.then(geometry=>geometry.dispose()).catch(()=>{});
  context.cache.clear();context.colorCache.clear();
}

export function createPointCloudViewport(canvas, stage, { pointSize = 1.5, onReset } = {}) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xffffff);
  const camera = new THREE.PerspectiveCamera(65, 1, .01, 100);
  camera.up.set(0, -1, 0);
  // Logarithmic depth preserves nearby detail when the grid contains distant points.
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, logarithmicDepthBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const controls = new OrbitControls(camera, canvas);
  controls.minDistance = .08;
  controls.zoomSpeed = .8;
  controls.rotateSpeed = .65;
  controls.enableDamping = false;
  const material = new THREE.PointsMaterial({ vertexColors: true, size: pointSize, sizeAttenuation: false, toneMapped: false });
  let cloud = null;
  let scheduled = false;

  function requestRender() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      renderer.render(scene, camera);
    });
  }

  function resetCamera(targetDepth, position = [-.12, -.08, -.45]) {
    // OpenCV camera axes: x right, y down, z forward.
    camera.position.set(...position);
    camera.up.set(0, -1, 0);
    controls.target.set(0, 0, targetDepth);
    controls.update();
    requestRender();
  }

  function setFarDepth(maximumDepth) {
    camera.far = Math.max(100, maximumDepth * 4);
    camera.updateProjectionMatrix();
  }

  function clearGeometry() {
    if (cloud) scene.remove(cloud);
    cloud = null;
  }

  function setGeometry(geometry) {
    clearGeometry();
    cloud = new THREE.Points(geometry, material);
    cloud.frustumCulled = false;
    scene.add(cloud);
    requestRender();
  }

  controls.addEventListener('change', requestRender);
  new ResizeObserver(() => {
    const { width, height } = stage.getBoundingClientRect();
    if (!width || !height) return;
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
    requestRender();
  }).observe(stage);

  canvas.addEventListener('keydown', event => {
    const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', '+', '=', '-', 'Home'];
    if (!keys.includes(event.key)) return;
    event.preventDefault();
    if (event.key === 'Home') {
      onReset?.();
      return;
    }
    const offset = camera.position.clone().sub(controls.target);
    const spherical = new THREE.Spherical().setFromVector3(offset);
    if (event.key === 'ArrowLeft') spherical.theta -= .08;
    if (event.key === 'ArrowRight') spherical.theta += .08;
    if (event.key === 'ArrowUp') spherical.phi -= .08;
    if (event.key === 'ArrowDown') spherical.phi += .08;
    if (event.key === '+' || event.key === '=') spherical.radius = Math.max(.08, spherical.radius * .9);
    if (event.key === '-') spherical.radius /= .9;
    spherical.makeSafe();
    camera.position.copy(controls.target).add(new THREE.Vector3().setFromSpherical(spherical));
    controls.update();
  });

  return { camera, controls, renderer, material, requestRender, resetCamera, setFarDepth, clearGeometry, setGeometry };
}

