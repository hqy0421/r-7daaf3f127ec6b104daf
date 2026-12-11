import { box, centerOf, clamp, inflate, intersection } from '../drawing/geometry.js';

export const STOCKS = [
  { id: 'field', title: '现场横样', width: 300, height: 200 },
  { id: 'portrait', title: '纵向纸', width: 200, height: 300 },
  { id: 'square', title: '方格纸', width: 240, height: 240 }
];

export const SCOPES = [
  { id: 'viewport', title: '当前视野' },
  { id: 'drawing', title: '整卷' },
  { id: 'object', title: '选中线附近' }
];

const MIN_CROP = 40;
export const MAX_SIDE = 4000;
// px/mm 换算为 PNG pHYs 所需的 px/m
const PX_PER_M_PER_PX_PER_MM = 1000;

function fitInside(rect, aspect, paper) {
  let width = Math.max(rect.width, Math.max(rect.height, MIN_CROP) * aspect, MIN_CROP);
  let height = width / aspect;
  if (width > paper.width || height > paper.height) {
    const scale = Math.min(paper.width / width, paper.height / height);
    width *= scale;
    height *= scale;
  }
  const anchor = centerOf(rect);
  return box(
    clamp(anchor.x - width / 2, paper.x, paper.x + paper.width - width),
    clamp(anchor.y - height / 2, paper.y, paper.y + paper.height - height),
    width,
    height
  );
}

function scopeArea(scope, paper, viewport, object) {
  if (scope === 'drawing') {
    return paper;
  }
  if (scope === 'object' && object) {
    return intersection(inflate(object.bounds, 95), paper) ?? paper;
  }
  return intersection(viewport, paper) ?? paper;
}

// 交付复核侧按相同规则推算期望像素尺寸
export function expectedPixelSize(stock, density) {
  const factor = Math.min(1, MAX_SIDE / (Math.max(stock.width, stock.height) * density));
  return {
    width: Math.round(stock.width * density * factor),
    height: Math.round(stock.height * density * factor),
    factor
  };
}

function proofDimensions(stock, density) {
  const expected = expectedPixelSize(stock, density);
  const factor = expected.factor;
  // 触顶缩小时写入文件的密度按实际像素数等比降低，保证纸面仍按标称毫米输出
  const effectivePxPerMm = density * factor;
  return {
    width: expected.width,
    height: expected.height,
    density,
    reduced: factor < 1,
    effectiveDensity: effectivePxPerMm,
    phys: {
      x: Math.round(effectivePxPerMm * PX_PER_M_PER_PX_PER_MM),
      y: Math.round(effectivePxPerMm * PX_PER_M_PER_PX_PER_MM),
      unit: 1
    }
  };
}

export function planProof(drawing, camera, config, selected) {
  const stock = STOCKS.find(candidate => candidate.id === config.stock) ?? STOCKS[0];
  const requested = scopeArea(config.scope, drawing.paper, camera.viewport(), selected);
  const size = proofDimensions(stock, config.density);
  const crop = config.scope === 'drawing'
    ? requested
    : fitInside(requested, stock.width / stock.height, drawing.paper);
  const scale = Math.min(size.width / crop.width, size.height / crop.height);
  return {
    ...size,
    stock,
    crop,
    scope: config.scope,
    requestedObject: selected?.id ?? null,
    scale,
    bytes: size.width * size.height * 4,
    marginX: (size.width - crop.width * scale) / 2,
    marginY: (size.height - crop.height * scale) / 2
  };
}
