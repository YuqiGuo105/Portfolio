// Use the visible pins' centre of mass in CSS pixels. A running render loop
// doesn't prove motion, and sub-pixel damping can change a PNG at rest.
export function globeDrift(pins, duration = 650) {
  return pins.evaluate(async (layer, ms) => {
    const center = () => {
      const pixels = layer.getContext("2d").getImageData(0, 0, layer.width, layer.height).data;
      let sum = 0, weight = 0;
      for (let i = 3; i < pixels.length; i += 4) {
        sum += pixels[i] * ((i >> 2) % layer.width);
        weight += pixels[i];
      }
      if (!weight) throw new Error("No visible pins to measure");
      return sum / weight * layer.clientWidth / layer.width;
    };
    const before = center();
    await new Promise(resolve => setTimeout(resolve, ms));
    return Math.abs(center() - before);
  }, duration);
}
