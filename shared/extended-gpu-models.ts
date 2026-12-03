import { GPU_MODELS } from './gpu-models';
/** Curated device identities. These are native engine metadata presets; the
 * physical GPU continues to render pixels. No hardware performance is emulated. */
export const EXTENDED_GPU_MODELS = [
  ...GPU_MODELS.map(gpu=>({...gpu,vendor:'NVIDIA'})),
  {name:'AMD Radeon RX 6600',id:'0x000073FF',vendor:'AMD'},
  {name:'AMD Radeon RX 6700 XT',id:'0x000073DF',vendor:'AMD'},
  {name:'AMD Radeon RX 6800',id:'0x000073BF',vendor:'AMD'},
  {name:'AMD Radeon RX 7600',id:'0x00007480',vendor:'AMD'},
  {name:'AMD Radeon(TM) Graphics',id:'0x00001638',vendor:'AMD'},
  {name:'Intel(R) UHD Graphics 620',id:'0x00005917',vendor:'Intel'},
  {name:'Intel(R) UHD Graphics 630',id:'0x00003E92',vendor:'Intel'},
  {name:'Intel(R) Iris(R) Xe Graphics',id:'0x00009A49',vendor:'Intel'},
  {name:'Intel(R) UHD Graphics 770',id:'0x00004680',vendor:'Intel'},
  {name:'Intel(R) Arc(TM) A770 Graphics',id:'0x000056A0',vendor:'Intel'},
];
export function extendedGpu(index:number){
  const gpu=EXTENDED_GPU_MODELS[index];
  const model=gpu.vendor==='NVIDIA'?`NVIDIA ${gpu.name}`:gpu.name;
  return {...gpu,webglVendor:`Google Inc. (${gpu.vendor})`,renderer:`ANGLE (${gpu.vendor}, ${model} (${gpu.id}) Direct3D11 vs_5_0 ps_5_0, D3D11)`};
}
