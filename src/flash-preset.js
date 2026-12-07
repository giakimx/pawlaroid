export const flashPresetVersion = 'pawlaroid-flash-v1';

// Apply the approved study treatment in place to a cropped canvas ImageData.
export function applyFlashPreset({ data, width, height }) {
  let sum = 0;
  let seed = 9123;
  for (let i = 0; i < data.length; i += 4) {
      sum += .2126 * data[i] + .7152 * data[i + 1] + .0722 * data[i + 2];
      // Advance past the grain sequence used by the study's first-treatment column.
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
  }
  const exposure = Math.max(.86, Math.min(1.2, 125 / (sum / (data.length / 4))));
  // A broad Gaussian light has no hard boundary. Use the visible crop's center.
  const radius=.40*Math.min(width,height);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const dx=(x+.5-width/2)/radius,dy=(y+.5-height/2)/radius;
      const light=Math.exp(-.5*(dx*dx+dy*dy));
      const i=4*(y*width+x),lum=.2126*data[i]+.7152*data[i+1]+.0722*data[i+2];
      seed=(Math.imul(1664525,seed)+1013904223)>>>0;
      const grain=(seed/4294967296-.5)*4;
      for(let c=0;c<3;c++){
          const base=lum+.82*(data[i+c]-lum);
          const value=Math.max(0,base*exposure*(1.39-.64*.70*(1-light))-12);
          const contrast=1.15*value;
          const tone=contrast<175?contrast:175+37*(1-Math.exp(-(contrast-175)/37));
          const shadowLift=17*Math.max(0,1-tone/80)**1.5;
          const highlight=Math.max(0,Math.min(1,(tone-110)/125));
          const ivory=highlight*highlight*(3-2*highlight);
          // The last term balances cyan and magenta while preserving luma.
          data[i+c]=3+tone+shadowLift+grain+(c===0?3:c===2?-5:0)*Math.min(1,tone/170)
              - (c===2?10:c===1?2:1)*ivory
              + (c===2?9.278:-.722)*Math.min(1,tone/170);
      }
  }
  // Target cyan and green, with each correction tapering into adjacent hues.
  for(let i=0;i<data.length;i+=4){
      const red = data[i], green = data[i+1], blue = data[i+2];
      const chroma = Math.max(red, green, blue) - Math.min(red, green, blue);
      if (chroma === 0) continue;
      const cyanWeight = Math.max(0, Math.min(green, blue) - red) / chroma;
      const greenWeight = green >= Math.max(red, blue) ? 1 - Math.abs(red - blue) / chroma : 0;
      const luma = .2126*red + .7152*green + .0722*blue;
      const strength = .60 * cyanWeight + .30 * greenWeight;
      for(let channel=0;channel<3;channel++) {
          data[i+channel] += (luma - data[i+channel]) * strength;
      }
  }
}
