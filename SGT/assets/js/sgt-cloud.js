import {
  createPointCloudContext, createPointCloudViewport,
  disposeContext, loadGeometry, loadPointCloudLibrary,
} from './point-cloud.js?v=8';

export async function createSgtPointCloud({ stage, canvas, preview, label, help, status, reset }) {
  await loadPointCloudLibrary();
  const viewport = createPointCloudViewport(canvas, stage, { onReset: resetCamera });
  let currentContext = null;
  let paused = false;

  function resetCamera() {
    const metadata = currentContext?.metadata;
    if (!metadata) return;
    const { width, height, stride } = metadata.tiers.detail;
    const [[fx, , cx], [, fy, cy]] = metadata.K;
    const aspect = stage.clientWidth / stage.clientHeight;
    // Use the capture camera's field of view as the base framing.
    const halfWidth = Math.max(cx, width * stride - cx) / fx;
    const halfHeight = Math.max(cy, height * stride - cy) / fy;
    viewport.camera.fov = Math.atan(1.035 * Math.max(halfHeight, halfWidth / aspect)) * 360 / Math.PI;
    viewport.camera.updateProjectionMatrix();
    const depth = metadata.camera_target_depth_m;
    viewport.resetCamera(depth, [-.28 * depth, -.14 * depth, -.08 * depth]);
  }

  function showInteractive(visible) {
    canvas.hidden = !visible;
    preview.hidden = visible;
    label.textContent = visible ? 'SGT point cloud (raw)' : 'SGT point cloud';
    help.hidden = !visible;
    reset.hidden = !visible;
  }

  reset.addEventListener('click', resetCamera);
  canvas.addEventListener('webglcontextlost', event => {
    event.preventDefault();
    paused = true;
    viewport.clearGeometry();
    disposeContext(currentContext);
    showInteractive(false);
    status.textContent = 'Interactive view paused. Reload the page to restore it.';
    status.hidden = false;
  });

  async function loadScene(metadataUrl, name) {
    if (paused) return;
    viewport.clearGeometry();
    disposeContext(currentContext);
    const context = createPointCloudContext();
    currentContext = context;
    showInteractive(false);
    status.hidden = true;

    try {
      const response = await fetch(metadataUrl, { signal: context.controller.signal });
      if (!response.ok) throw new Error(`Point-cloud metadata request failed (${response.status})`);
      context.metadata = await response.json();
      if (context.metadata.format !== 'depth-grid-f32-v1') throw new Error('Unsupported point-cloud format');
      const fast = await loadGeometry(context, 'ours', 'preview');
      if (paused || context !== currentContext) return;
      viewport.setFarDepth(context.metadata.scene_max_depth_m);
      resetCamera();
      viewport.setGeometry(fast);
      canvas.setAttribute('aria-label', `Interactive raw SGT point cloud for ${name}. Use arrow keys to rotate and plus or minus to zoom.`);
      showInteractive(true);
    } catch (error) {
      if (paused || context !== currentContext) return;
      console.error(error);
      status.textContent = 'The interactive point cloud could not load for this scene.';
      status.hidden = false;
      return;
    }

    // Present the fast cloud before requesting the detailed geometry.
    await new Promise(resolve => requestAnimationFrame(resolve));
    if (paused || context !== currentContext) return;
    try {
      const detailed = await loadGeometry(context, 'ours', 'detail');
      if (!paused && context === currentContext) viewport.setGeometry(detailed);
    } catch {
      // Keep the interactive preview available if the larger buffer fails.
    }
  }

  return loadScene;
}
