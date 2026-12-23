import { useState } from "react";
import { Button } from "../../../components/ui/Button.jsx";

// Keep a small raster inside the versioned identity. No external URL or original file is stored.
async function thumbnail(file) {
  if (!["image/png","image/jpeg"].includes(file.type) || file.size > 4000000) throw new Error("Choose a PNG or JPEG under 4 MB.");
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    for (const width of [180,144,112,96,72,56,40]) {
      const scale = Math.min(1,width/bitmap.width,(width/2)/bitmap.height);
      canvas.width = Math.max(1,Math.round(bitmap.width*scale));
      canvas.height = Math.max(1,Math.round(bitmap.height*scale));
      const ctx = canvas.getContext("2d");
      ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
      const png = canvas.toDataURL("image/png");
      if (png.length<=2000) return png;
      ctx.globalCompositeOperation = "destination-over";
      ctx.fillStyle = "#fff";
      ctx.fillRect(0,0,canvas.width,canvas.height);
      const jpg = canvas.toDataURL("image/jpeg",0.78);
      if (jpg.length<=2000) return jpg;
    }
    throw new Error("Try a simpler logo.");
  } finally { bitmap.close(); }
}
export function BusinessLogo({value,onChange,onBusy}) {
  const [error,setError] = useState("");
  async function choose(event) {
    const file = event.target.files[0];
    if (!file) return;
    event.target.value = "";
    setError(""); onBusy(true);
    try { onChange(await thumbnail(file)); }
    catch (reason) { setError(reason.message); }
    finally { onBusy(false); }
  }
  return <div className="business-logo">
    <label>Logo (optional)<input type="file" accept="image/png,image/jpeg" onChange={choose}/></label>
    {value && <><img src={value} alt="Company logo"/><Button type="button" onClick={()=>onChange(undefined)}>Remove logo</Button></>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
