import { profilePng, densityLabel, physicalMillimeters } from './png-profile.js';

const PNG_MAGIC = [137, 80, 78, 71, 13, 10, 26, 10];
// pHYs 为整数 px/m，允许四舍五入带来的微小偏差
const DENSITY_TOLERANCE = 0.5;

function parseHeader(buffer) {
  const bytes = new Uint8Array(buffer);
  if (bytes.length < 33 || !PNG_MAGIC.every((byte, index) => byte === bytes[index])) {
    throw new Error('文件缺少可读的 PNG 文件头');
  }
  const view = new DataView(buffer);
  if (view.getUint32(8) !== 13 || String.fromCharCode(...bytes.slice(12, 16)) !== 'IHDR') {
    throw new Error('无法读取 PNG 的 IHDR');
  }
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  if (width === 0 || height === 0) {
    throw new Error('PNG 尺寸必须大于零');
  }
  return {
    width,
    height,
    bitDepth: view.getUint8(24),
    colorType: view.getUint8(25)
  };
}

function densityFlags(profile, expectedPxPerMm) {
  const flags = [];
  const density = profile.density;
  if (!density) {
    flags.push('无文件内实物密度声明，打印端无法仅凭 PNG 确定实物尺寸');
    return flags;
  }
  if (density.unit !== 'meter') {
    flags.push('密度仅声明像素比例，未给出公制实物尺寸');
    return flags;
  }
  if (expectedPxPerMm) {
    const xPxPerMm = density.x / 1000;
    const yPxPerMm = density.y / 1000;
    if (Math.abs(xPxPerMm - expectedPxPerMm) > DENSITY_TOLERANCE
        || Math.abs(yPxPerMm - expectedPxPerMm) > DENSITY_TOLERANCE) {
      flags.push('文件内密度 ' + densityLabel(density) + ' 与所选纸型期望的 '
        + expectedPxPerMm.toFixed(2) + ' px/mm 不同');
    }
  }
  return flags;
}

export async function inspectPng(file, expected) {
  const header = parseHeader(await file.slice(0, 33).arrayBuffer());
  const flags = [];
  if (header.width !== expected.width || header.height !== expected.height) {
    flags.push('像素尺寸与当前纸面设定不同');
  }
  if (header.bitDepth !== 8) {
    flags.push('位深不是当前工作台使用的 8 位');
  }
  const profile = await profilePng(file, header);
  flags.push(...densityFlags(profile, expected.pxPerMm));
  return {
    ...header,
    profile,
    physicalMm: physicalMillimeters(header, profile.density),
    name: file.name,
    bytes: file.size,
    reference: {
      width: expected.width,
      height: expected.height,
      pxPerMm: expected.pxPerMm,
      stockMm: expected.stockMm
    },
    flags
  };
}

export function inspectionSummary(report) {
  const color = new Map([[2, 'RGB'], [3, '索引色'], [4, '灰度和透明度'], [6, 'RGBA']]);
  const physical = report.physicalMm;
  const sizeText = physical
    ? (Math.round(physical.width * 10) / 10).toLocaleString('zh-CN') + ' × '
      + (Math.round(physical.height * 10) / 10).toLocaleString('zh-CN') + ' mm'
    : '未声明';
  return {
    title: report.flags.length ? '需另行核对' : '尺寸相符',
    details: [
      ['文件', report.name],
      ['图像', report.width + ' × ' + report.height + ' px'],
      ['来源设定', report.reference.width + ' × ' + report.reference.height + ' px'],
      ['所选纸面', report.reference.stockMm.width + ' × ' + report.reference.stockMm.height + ' mm'],
      ['文件内密度', densityLabel(report.profile.density)],
      ['声明实物尺寸', sizeText],
      ['像素', report.bitDepth + ' 位 ' + (color.get(report.colorType) ?? '灰度')],
      ['文件字节', report.bytes.toLocaleString('zh-CN')],
      ...report.flags.map(flag => ['提示', flag])
    ]
  };
}
