const byId=id=>document.getElementById(id);

// Paper figures are available without WebGL or the comparison module.
const dialog=byId('figure-dialog');
for(const button of document.querySelectorAll('[data-enlarge]')) {
  button.addEventListener('click',()=>{
    byId('figure-dialog-title').textContent=button.dataset.title;
    const image=byId('figure-dialog-image');
    image.src=button.dataset.enlarge;image.alt=button.querySelector('img').alt;
    dialog.showModal();
  });
}
byId('close-figure').addEventListener('click',()=>dialog.close());
dialog.addEventListener('click',event=>{if(event.target===dialog) {const r=dialog.getBoundingClientRect();if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)dialog.close();}});

function mountSgtResults() {
  const scene = byId('sgt-scene');
  const strip = byId('sgt-thumbnails');
  const previous = byId('sgt-previous');
  const next = byId('sgt-next');
  const panels = [...document.querySelectorAll('[data-sgt-image]')].map(button => ({
    button,
    image: button.querySelector('img'),
    key: button.dataset.sgtImage,
    label: button.dataset.title,
  }));
  const preview = panels.find(panel => panel.key === 'cloud').button;
  const stage = byId('sgt-cloud-stage');
  const status = byId('sgt-cloud-status');
  const directory = 'assets/sgt-results';
  let loadCloud;

  function updateImage(panel) {
    const name = scene.selectedOptions[0].textContent;
    const path = `${directory}/${scene.value}/${panel.key === 'cloud' ? 'oblique' : panel.key}.webp`;
    const label = panel.label;
    if (panel.image.getAttribute('src') !== path) panel.image.src = path;
    panel.image.alt = `${label} for ${name}`;
    panel.button.setAttribute('aria-label', `Enlarge ${label} for ${name}`);
    panel.button.dataset.title = `${name} · ${label}`;
    panel.button.dataset.enlarge = path;
  }

  function selectScene(index) {
    scene.selectedIndex = index;
    previous.disabled = index === 0;
    next.disabled = index === scene.options.length - 1;
    panels.forEach(updateImage);
    loadSelectedCloud();
    for (const [position, button] of [...strip.children].entries()) {
      button.setAttribute('aria-current', String(position === index));
    }
    const bounds = strip.getBoundingClientRect();
    const selected = strip.children[index].getBoundingClientRect();
    strip.scrollLeft += selected.left - bounds.left - (bounds.width - selected.width) / 2;
  }

  function loadSelectedCloud() {
    loadCloud?.(`${directory}/${scene.value}/point-cloud.json`, scene.selectedOptions[0].textContent);
  }

  async function startPointCloud() {
    try {
      const { createSgtPointCloud } = await import('./sgt-cloud.js?v=8');
      loadCloud = await createSgtPointCloud({
        stage,
        canvas: byId('sgt-cloud-canvas'),
        preview,
        label: byId('sgt-cloud-label'),
        help: byId('sgt-cloud-help'),
        status,
        reset: byId('sgt-cloud-reset'),
      });
      loadSelectedCloud();
    } catch {
      status.textContent = 'Interactive point clouds require a browser with WebGL.';
      status.hidden = false;
    }
  }

  for (const [index, option] of [...scene.options].entries()) {
    const button = document.createElement('button');
    button.type = 'button';
    button.title = option.textContent;
    button.setAttribute('aria-label', option.textContent);
    const thumbnail = document.createElement('img');
    thumbnail.alt = '';
    thumbnail.loading = 'lazy';
    thumbnail.decoding = 'async';
    thumbnail.src = `${directory}/${option.value}/thumbnail.webp`;
    button.append(thumbnail);
    button.addEventListener('click', () => selectScene(index));
    strip.append(button);
  }

  scene.addEventListener('change', () => selectScene(scene.selectedIndex));
  previous.addEventListener('click', () => selectScene(scene.selectedIndex - 1));
  next.addEventListener('click', () => selectScene(scene.selectedIndex + 1));
  byId('sgt-controls').hidden = false;
  selectScene(scene.selectedIndex);

  if (location.protocol === 'file:') {
    status.textContent = 'Start the local HTTP preview to rotate the point cloud.';
    status.hidden = false;
  } else if ('IntersectionObserver' in window) {
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      startPointCloud();
    }, { rootMargin: '240px' });
    observer.observe(stage);
  } else {
    startPointCloud();
  }
}

mountSgtResults();

const tabs=[...document.querySelectorAll('[role="tab"]')];
function activateTab(tab) {
  for(const item of tabs) {
    const selected=item===tab;
    item.setAttribute('aria-selected',String(selected));item.tabIndex=selected?0:-1;
    byId(item.getAttribute('aria-controls')).hidden=!selected;
  }
}
tabs.forEach((tab,index)=>{
  tab.addEventListener('click',()=>activateTab(tab));
  tab.addEventListener('keydown',event=>{
    if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
    event.preventDefault();
    const next=event.key==='Home'?tabs[0]:event.key==='End'?tabs.at(-1):tabs[(index+(event.key==='ArrowRight'?1:tabs.length-1))%tabs.length];
    activateTab(next);next.focus();
  });
});
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    // Some browsers or preview contexts restrict the Clipboard API.
  }

  const previousFocus = document.activeElement;
  const input = document.createElement('textarea');
  input.value = text;
  input.readOnly = true;
  input.style.position = 'fixed';
  input.style.opacity = '0';
  document.body.append(input);
  input.focus({ preventScroll: true });
  input.select();
  try {
    if (!document.execCommand('copy')) throw new Error('Copy unavailable');
  } finally {
    input.remove();
    previousFocus?.focus({ preventScroll: true });
  }
}

byId('copy-citation').addEventListener('click',async()=>{
  try {
    await copyText(byId('bibtex').textContent);
    byId('copy-status').textContent='Citation copied.';byId('copy-citation').textContent='Copied';
    setTimeout(()=>{byId('copy-citation').textContent='Copy BibTeX';},2000);
  } catch {byId('copy-status').textContent='Select the citation text to copy it.';}
});

function showComparisonFallback(message) {
  const notice = byId('global-error');
  notice.textContent = message;
  notice.hidden = false;
  byId('view-controls').hidden = true;
  byId('point-clouds').hidden = true;
  byId('image-comparison').open = true;
}

async function loadComparison() {
  try {
    const [{ mountComparison }, response] = await Promise.all([
      import('./comparison.js?v=8'),
      fetch('assets/data/gallery.json', { cache: 'no-cache' }),
    ]);
    if (!response.ok) throw new Error(`Gallery request failed (${response.status})`);
    await mountComparison(await response.json());
  } catch (error) {
    console.error(error);
    showComparisonFallback('The interactive comparison could not start. Reload the page to try again.');
  }
}

if (location.protocol === 'file:') {
  showComparisonFallback('The 3D viewer needs the local HTTP preview. Run py SGT/tools/preview.py from the workspace, then ');
  const preview = document.createElement('a');
  preview.href = 'http://127.0.0.1:8766/#comparison';
  preview.textContent = 'open the interactive preview';
  byId('global-error').append(preview, '.');
} else if (new URLSearchParams(location.hash.slice(1)).has('scene')) {
  byId('comparison').scrollIntoView();
  loadComparison();
} else if (location.hash === '#comparison' || !('IntersectionObserver' in window)) {
  loadComparison();
} else {
  const observer = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) return;
    observer.disconnect();
    loadComparison();
  }, { rootMargin: '240px' });
  observer.observe(byId('comparison'));
}
