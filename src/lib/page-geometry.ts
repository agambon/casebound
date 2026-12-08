import * as THREE from 'three';

const WIDTH_SEGS = 32;
const HEIGHT_SEGS = 6;

/**
 * Generates a lightweight warm-daylight museum-studio PMREM environment texture.
 * Provides natural softbox specular roll-off on matte, satin, cloth, and gloss covers
 * without downloading any external HDR asset.
 */
export function createStudioEnvironment(renderer: THREE.WebGLRenderer): THREE.Texture {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color('#E8E2D7');

  // Overhead warm-white softbox panel.
  const topPanel = new THREE.Mesh(
    new THREE.PlaneGeometry(14, 10),
    new THREE.MeshBasicMaterial({
      color: new THREE.Color(1.45, 1.42, 1.36),
      side: THREE.DoubleSide,
    }),
  );
  topPanel.position.set(0, 8, 2);
  topPanel.rotation.x = Math.PI / 2;
  envScene.add(topPanel);

  // Left-front key softbox for crisp spine/cover edge highlights.
  const keyPanel = new THREE.Mesh(
    new THREE.PlaneGeometry(8, 10),
    new THREE.MeshBasicMaterial({
      color: new THREE.Color(1.7, 1.62, 1.48),
      side: THREE.DoubleSide,
    }),
  );
  keyPanel.position.set(-7, 3, 6);
  keyPanel.lookAt(0, 0, 0);
  envScene.add(keyPanel);

  // Right cool fill panel for subtle depth separation.
  const fillPanel = new THREE.Mesh(
    new THREE.PlaneGeometry(10, 8),
    new THREE.MeshBasicMaterial({
      color: new THREE.Color(0.92, 0.98, 1.08),
      side: THREE.DoubleSide,
    }),
  );
  fillPanel.position.set(8, 2, 4);
  fillPanel.lookAt(0, 0, 0);
  envScene.add(fillPanel);

  // Warm parchment bounce floor underneath.
  const bounceFloor = new THREE.Mesh(
    new THREE.PlaneGeometry(20, 20),
    new THREE.MeshBasicMaterial({ color: new THREE.Color('#D5CDBE'), side: THREE.DoubleSide }),
  );
  bounceFloor.position.set(0, -6, 0);
  bounceFloor.rotation.x = -Math.PI / 2;
  envScene.add(bounceFloor);

  const rt = pmrem.fromScene(envScene, 0.04);
  pmrem.dispose();

  // Clean up temporary geometry/materials in envScene.
  envScene.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.geometry.dispose();
      (obj.material as THREE.Material).dispose();
    }
  });

  return rt.texture;
}

/**
 * Computes a soft radial contact shadow texture placed beneath the book.
 */
export function createContactShadowTexture(): THREE.CanvasTexture {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;

  const g = ctx.createRadialGradient(
    size / 2,
    size / 2,
    size * 0.08,
    size / 2,
    size / 2,
    size * 0.49,
  );
  g.addColorStop(0, 'rgba(20, 26, 34, 0.28)');
  g.addColorStop(0.55, 'rgba(20, 26, 34, 0.11)');
  g.addColorStop(1, 'rgba(20, 26, 34, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Builds an outer spine shell spanning local Z = [0..spineSpan] centered at Y = 0,
 * with outward normal along -X (when closed). U runs 0 (back cover edge, z=0)
 * to 1 (front cover edge, z=spineSpan) so cover wrap spine art reads right-side-up
 * with zero horizontal mirroring.
 */
export function createSpineOuterGeometry(
  spineSpan: number,
  boardH: number,
  rounded: boolean,
): THREE.BufferGeometry {
  const segs = rounded ? 14 : 4;
  const geo = new THREE.BufferGeometry();
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const bulge = rounded ? Math.min(spineSpan * 0.14, 0.055) : spineSpan * 0.025;
  const halfH = boardH / 2;

  for (let i = 0; i <= segs; i++) {
    const u = i / segs; // 0 = back edge (z=0), 1 = front edge (z=spineSpan)
    const z = u * spineSpan;
    const x = -Math.sin(u * Math.PI) * bulge;

    // Bottom (v=0) and top (v=1).
    positions.push(x, -halfH, z);
    uvs.push(u, 0);
    positions.push(x, halfH, z);
    uvs.push(u, 1);
  }

  for (let i = 0; i < segs; i++) {
    const b0 = i * 2;
    const t0 = b0 + 1;
    const b1 = b0 + 2;
    const t1 = b0 + 3;
    // CCW when viewed from -X (left is -Z = b0, right is +Z = b1, up is +Y = t0).
    indices.push(b0, b1, t1);
    indices.push(b0, t1, t0);
  }

  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds the inner spine strip closing the thickness of the spine case.
 */
export function createSpineInnerGeometry(
  spineSpan: number,
  boardH: number,
  thickness: number,
): THREE.BufferGeometry {
  const geo = new THREE.BoxGeometry(thickness, boardH, spineSpan);
  geo.translate(thickness / 2, 0, spineSpan / 2);
  return geo;
}

/**
 * Builds a subdivided curved sheet mesh with baked vertex-color gutter ambient occlusion.
 * Call `updateRestingPageGeometry` or `updateTurningSheetGeometry` whenever block heights
 * or turn progress changes.
 */
export function createSheetBufferGeometry(
  pageW: number,
  pageH: number,
  side: 'left' | 'right',
  reverseWinding = false,
): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  const cols = WIDTH_SEGS + 1;
  const rows = HEIGHT_SEGS + 1;
  const positions = new Float32Array(cols * rows * 3);
  const normals = new Float32Array(cols * rows * 3);
  const colors = new Float32Array(cols * rows * 3);
  const uvs = new Float32Array(cols * rows * 2);
  const indices: number[] = [];

  for (let r = 0; r < rows; r++) {
    const v = r / HEIGHT_SEGS;
    const y = (v - 0.5) * pageH;
    for (let c = 0; c < cols; c++) {
      const s = c / WIDTH_SEGS; // 0 = gutter edge, 1 = fore-edge
      const idx = r * cols + c;
      positions[idx * 3] = side === 'right' ? s * pageW : -s * pageW;
      positions[idx * 3 + 1] = y;
      positions[idx * 3 + 2] = 0;

      normals[idx * 3] = 0;
      normals[idx * 3 + 1] = 0;
      normals[idx * 3 + 2] = reverseWinding ? -1 : 1;

      // Subtle gutter AO shadow darkening smoothly near the spine valley (s -> 0).
      const ao = 0.72 + 0.28 * Math.pow(Math.min(1, s / 0.26), 0.62);
      colors[idx * 3] = ao;
      colors[idx * 3 + 1] = ao * 0.992;
      colors[idx * 3 + 2] = ao * 0.978;

      // UV horizontally right-reading when viewed from +Z.
      uvs[idx * 2] = side === 'right' ? s : 1 - s;
      uvs[idx * 2 + 1] = v;
    }
  }

  for (let r = 0; r < HEIGHT_SEGS; r++) {
    for (let c = 0; c < WIDTH_SEGS; c++) {
      const i0 = r * cols + c;
      const i1 = i0 + 1;
      const i2 = i0 + cols;
      const i3 = i2 + 1;

      const flip = (side === 'left') !== reverseWinding;
      if (!flip) {
        indices.push(i0, i1, i3, i0, i3, i2);
      } else {
        indices.push(i0, i3, i1, i0, i2, i3);
      }
    }
  }

  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

/**
 * Evaluates a realistic resting open-book page arch profile Z(s) where s in [0..1]
 * runs from the center gutter (s = 0) to the outer fore-edge (s = 1).
 */
export function evaluateRestingZ(
  s: number,
  gutterZ: number,
  edgeZ: number,
  archHeight: number,
  openAmount: number,
): number {
  const flatBase = gutterZ + (edgeZ - gutterZ) * Math.pow(s, 0.42);
  // Rise cleanly out of the binding crease, crest near s ~ 0.34, settle gently onto stack edge.
  const rise = Math.sin(Math.pow(s, 0.72) * Math.PI);
  const arch = rise * archHeight * openAmount;
  return flatBase + arch;
}

/**
 * Shared resting gutter ambient-occlusion curve so turning leaves match resting pages
 * bit-for-bit at liftoff (t = 0) and touchdown (t = 1) at any arch flatten amount.
 */
export function evaluateRestingAo(s: number, archHeight: number, openAmount: number): number {
  const shadowDepth = Math.min(0.32, 0.08 + archHeight * 1.45) * openAmount;
  return 1 - shadowDepth * Math.pow(1 - Math.min(1, s / 0.28), 2.1);
}

/**
 * Deforms a resting left or right curved spread page directly in place (zero allocations).
 */
export function updateRestingPageGeometry(
  geo: THREE.BufferGeometry,
  options: {
    side: 'left' | 'right';
    pageW: number;
    pageH: number;
    gutterX: number;
    gutterZ: number;
    edgeZ: number;
    archHeight: number;
    openAmount: number;
  },
): void {
  const { side, pageW, pageH, gutterX, gutterZ, edgeZ, archHeight, openAmount } = options;
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const col = geo.getAttribute('color') as THREE.BufferAttribute;
  const cols = WIDTH_SEGS + 1;
  const rows = HEIGHT_SEGS + 1;
  const dir = side === 'right' ? 1 : -1;

  for (let c = 0; c < cols; c++) {
    const s = c / WIDTH_SEGS;
    // Slight horizontal foreshortening matches curved paper arc length so fore-edge meets stack cleanly.
    const x = gutterX + dir * s * pageW;
    const z = evaluateRestingZ(s, gutterZ, edgeZ, archHeight, openAmount);

    // Stronger gutter shadow when open arch is deeper; flatter when zoomed or layflat-bound.
    const ao = evaluateRestingAo(s, archHeight, openAmount);

    for (let r = 0; r < rows; r++) {
      const idx = r * cols + c;
      const v = r / HEIGHT_SEGS;
      pos.setXYZ(idx, x, (v - 0.5) * pageH, z);
      col.setXYZ(idx, ao, ao * 0.992, ao * 0.98);
    }
  }

  pos.needsUpdate = true;
  col.needsUpdate = true;
  geo.computeVertexNormals();
}

/**
 * Deforms a paired front/back turning-sheet geometry along an arc-length-preserving
 * curve from the right stack (t = 0) smoothly over the gutter to the left stack (t = 1).
 * Includes subtle vertical corner-lift lag for natural hand-turned paper motion.
 */
export function updateTurningSheetPair(
  frontGeo: THREE.BufferGeometry,
  backGeo: THREE.BufferGeometry,
  options: {
    /** Turn progress t in [0..1]: 0 = resting on right stack, 1 = resting on left stack. */
    t: number;
    pageW: number;
    pageH: number;
    gutterX: number;
    gutterZ: number;
    rightEdgeZ: number;
    leftEdgeZ: number;
    archHeight: number;
    /** Vertical z-lift above resting stack when on the right side (t = 0). */
    rightLift: number;
    /** Vertical z-lift above resting stack when on the left side (t = 1). */
    leftLift: number;
    /** True during rapid multi-leaf riffles: uses snappier sine lift so closely spaced leaves never intersect. */
    riffle?: boolean;
  },
): void {
  const {
    t,
    pageW,
    pageH,
    gutterX,
    gutterZ,
    rightEdgeZ,
    leftEdgeZ,
    archHeight,
    rightLift,
    leftLift,
    riffle = false,
  } = options;

  const fPos = frontGeo.getAttribute('position') as THREE.BufferAttribute;
  const bPos = backGeo.getAttribute('position') as THREE.BufferAttribute;
  const fCol = frontGeo.getAttribute('color') as THREE.BufferAttribute;
  const bCol = backGeo.getAttribute('color') as THREE.BufferAttribute;

  const cols = WIDTH_SEGS + 1;
  const rows = HEIGHT_SEGS + 1;
  const segLen = pageW / WIDTH_SEGS;
  const sheetHalfThick = riffle ? 0.0014 : 0.002;
  const baseClearance = 0.0055;

  // Account for actual thick-book stack elevation slope from gutter valley up to outer fore-edges.
  const rightSlopeAngle = Math.atan2(Math.max(0, rightEdgeZ - gutterZ) + archHeight * 0.65, pageW);
  const leftSlopeAngle = Math.atan2(Math.max(0, leftEdgeZ - gutterZ) + archHeight * 0.65, pageW);
  const minHingeAngle = Math.min(0.45, rightSlopeAngle + 0.04);
  const maxHingeAngle = Math.PI - Math.min(0.45, leftSlopeAngle + 0.04);

  // Smooth cubic ease for single hand-turned leaves; crisp sine ease for multi-leaf thumb riffles
  // so every staggered leaf rises strictly clear of the leaf launching right behind it.
  const clampedT = Math.max(0, Math.min(1, t));
  const smoothT = riffle
    ? 0.5 - 0.5 * Math.cos(clampedT * Math.PI)
    : clampedT < 0.5
      ? 4 * clampedT * clampedT * clampedT
      : 1 - Math.pow(-2 * clampedT + 2, 3) / 2;
  const midBell = Math.sin(clampedT * Math.PI);
  // Symmetric bell lift ensures strictly increasing z with t on the right (0..0.5) and
  // strictly decreasing z with t on the left (0.5..1.0), preventing any leaf-on-leaf clipping
  // regardless of how many leaves are queued in a thumb-riffle wave.
  const bellLift = riffle ? midBell * 0.036 : 0;
  const activeLift = rightLift * (1 - smoothT) + leftLift * smoothT + bellLift;
  const blendSpan = riffle ? 0.1 : 0.2;

  for (let r = 0; r < rows; r++) {
    const v = r / HEIGHT_SEGS; // 0 = bottom (thumb corner), 1 = top
    const y = (v - 0.5) * pageH;

    // Bottom corner leads slightly as if lifted by a thumb.
    const cornerLead = (1 - v) * (riffle ? 0.055 : 0.09) * midBell;
    const localT = Math.max(0, Math.min(1, smoothT + cornerLead));
    const rootAngle = minHingeAngle + localT * (maxHingeAngle - minHingeAngle);

    let cx = gutterX;
    let cz = gutterZ + baseClearance + activeLift;

    // Blend seamlessly into the resting arch right at the start (t near 0) and finish (t near 1).
    const restBlendR = Math.max(0, 1 - clampedT / blendSpan);
    const restBlendL = Math.max(0, (clampedT - (1 - blendSpan)) / blendSpan);

    for (let c = 0; c < cols; c++) {
      const s = c / WIDTH_SEGS;
      let px = cx;
      let pz = cz;
      let localSegAngle = rootAngle;

      if (c > 0) {
        // Inner half arches upward like real hinged paper; outer fore-edge trails with S-flex.
        const curlLag = -Math.sin(localT * Math.PI) * Math.pow(s, 1.15) * (riffle ? 0.34 : 0.48);
        const spineBend = Math.cos(rootAngle) * (1 - s) * archHeight * 1.05;
        localSegAngle = Math.max(
          minHingeAngle,
          Math.min(maxHingeAngle, rootAngle + curlLag + spineBend),
        );
        cx += Math.cos(localSegAngle) * segLen;
        cz += Math.sin(localSegAngle) * segLen;
        px = cx;
        pz = cz;
      }

      if (restBlendR > 0) {
        const k = restBlendR * restBlendR * (3 - 2 * restBlendR);
        const rx = gutterX + s * pageW;
        const rz =
          evaluateRestingZ(s, gutterZ, rightEdgeZ, archHeight, 1) +
          baseClearance +
          rightLift +
          bellLift;
        px = px * (1 - k) + rx * k;
        pz = pz * (1 - k) + rz * k;
        localSegAngle = localSegAngle * (1 - k) + 0 * k;
      } else if (restBlendL > 0) {
        const k = restBlendL * restBlendL * (3 - 2 * restBlendL);
        const lx = gutterX - s * pageW;
        const lz =
          evaluateRestingZ(s, gutterZ, leftEdgeZ, archHeight, 1) +
          baseClearance +
          leftLift +
          bellLift;
        px = px * (1 - k) + lx * k;
        pz = pz * (1 - k) + lz * k;
        localSegAngle = localSegAngle * (1 - k) + Math.PI * k;
      }

      // Guarantee the leaf never dips below the curved resting stack or a lower-ranked turning leaf.
      if (px >= gutterX) {
        const sFloor = Math.min(1, (px - gutterX) / Math.max(0.001, pageW));
        const floorZ =
          evaluateRestingZ(sFloor, gutterZ, rightEdgeZ, archHeight, 1) +
          baseClearance +
          rightLift +
          bellLift;
        if (pz < floorZ) pz = floorZ;
      } else {
        const sFloor = Math.min(1, (gutterX - px) / Math.max(0.001, pageW));
        const floorZ =
          evaluateRestingZ(sFloor, gutterZ, leftEdgeZ, archHeight, 1) +
          baseClearance +
          leftLift +
          bellLift;
        if (pz < floorZ) pz = floorZ;
      }

      // Offset front and back skins strictly perpendicular to the local curve tangent to prevent z-fighting.
      const nAngle = localSegAngle + Math.PI / 2;
      const nx = Math.cos(nAngle) * sheetHalfThick;
      const nz = Math.sin(nAngle) * sheetHalfThick;

      const idx = r * cols + c;
      fPos.setXYZ(idx, px + nx, y, pz + nz);
      bPos.setXYZ(idx, px - nx, y, pz - nz);

      // Blend smoothly from exact resting gutter AO at t = 0 and t = 1 into airborne bend shading
      // (zero brightness or hue jump at liftoff or touchdown, even when flattened in Zoom mode).
      const restAo = evaluateRestingAo(s, archHeight, 1);
      const airAo = Math.min(restAo, 0.78 + 0.22 * Math.min(1, s / 0.25));
      const bellEase = midBell * midBell;
      const ao = restAo + (airAo - restAo) * bellEase;
      const foldShade = ao * (1 - 0.055 * bellEase * Math.sin(s * Math.PI));
      fCol.setXYZ(idx, foldShade, foldShade * 0.992, foldShade * 0.98);
      bCol.setXYZ(idx, foldShade, foldShade * 0.992, foldShade * 0.98);
    }
  }

  fPos.needsUpdate = true;
  bPos.needsUpdate = true;
  fCol.needsUpdate = true;
  bCol.needsUpdate = true;
  frontGeo.computeVertexNormals();
  backGeo.computeVertexNormals();
}

/**
 * Builds a subdivided curved-top half-block (WIDTH_SEGS along X) so its top, head (+Y),
 * and tail (-Y) surfaces match the exact curved open-book page arch with zero gutter clipping.
 * Material group indices match standard BoxGeometry order:
 *   0: outer fore-edge (+X right / -X left -> striped leaves + optional range markers)
 *   1: inner spine face (plain paper)
 *   2: head (+Y curved leaf stripes)
 *   3: tail (-Y curved leaf stripes)
 *   4: top cap (curved, hidden under top resting page when open, plain paper)
 *   5: bottom cap (flat, resting on inner endpaper)
 */
export function createHalfBlockGeometry(
  width: number,
  height: number,
  thickness: number,
  side: 'left' | 'right',
): THREE.BufferGeometry {
  const geo = new THREE.BoxGeometry(width, height, Math.max(0.001, thickness), WIDTH_SEGS, 1, 1);
  // Anchor along spine (x = 0) and bottom face (z = 0).
  geo.translate(side === 'right' ? width / 2 : -width / 2, 0, Math.max(0.001, thickness) / 2);

  // Store normalized (s in [0..1] from gutter to fore-edge, isTop in {0, 1}) once for fast updates.
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const meta = new Float32Array(pos.count * 2);
  const safeT = Math.max(0.001, thickness);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const s = Math.max(0, Math.min(1, Math.abs(x) / Math.max(0.0001, width)));
    const isTop = z > safeT * 0.5 ? 1 : 0;
    meta[i * 2] = s;
    meta[i * 2 + 1] = isTop;
  }
  geo.setAttribute('aBlockMeta', new THREE.BufferAttribute(meta, 2));
  return geo;
}

/**
 * Updates top vertices of a half-block in place so it stays strictly beneath the curved
 * resting spread page at every column s in [0..1] and yields realistic curved head/tail edges.
 */
export function updateHalfBlockGeometry(
  geo: THREE.BufferGeometry,
  options: {
    gutterZ: number;
    edgeZ: number;
    archHeight: number;
    openAmount: number;
    /** Small recess under the curved top page to guarantee zero z-fighting or clipping. */
    clearance?: number;
  },
): void {
  const { gutterZ, edgeZ, archHeight, openAmount } = options;
  const clearance = options.clearance ?? 0.003;
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const meta = geo.getAttribute('aBlockMeta') as THREE.BufferAttribute;
  if (!meta) return;

  for (let i = 0; i < pos.count; i++) {
    const isTop = meta.getY(i);
    if (isTop < 0.5) {
      pos.setZ(i, 0);
      continue;
    }
    const s = meta.getX(i);
    const targetZ =
      openAmount <= 0.01
        ? edgeZ
        : Math.max(
            0.0015,
            evaluateRestingZ(s, gutterZ, edgeZ, archHeight, openAmount) - clearance * openAmount,
          );
    pos.setZ(i, targetZ);
  }

  pos.needsUpdate = true;
  geo.computeVertexNormals();
}
