import os, sys, json
from pathlib import Path
import numpy as np
from PIL import Image, ImageFilter

ROOT_DIR = Path(__file__).resolve().parent.parent
OUT_DIR = str(ROOT_DIR / "public" / "assets")
VERIFY_DIR = str(ROOT_DIR / ".verify")
os.makedirs(OUT_DIR, exist_ok=True)
os.makedirs(VERIFY_DIR, exist_ok=True)

def load_rgb(path, size=None):
    im = Image.open(path).convert("RGB")
    if size and im.size != size:
        im = im.resize(size, Image.Resampling.LANCZOS)
    return im

def main(mapping_json):
    with open(mapping_json) as f:
        files = json.load(f)

    base_im = load_rgb(files["base_blue"])
    W, H = base_im.size
    target_w = min(W, 1920)
    target_h = int(round(H * (target_w / W)))
    target_size = (target_w, target_h)
    print(f"Master: {W}x{H} -> Export: {target_w}x{target_h}")

    loaded = {}
    for key, path in files.items():
        if not path or not os.path.exists(path):
            print(f"MISSING {key}: {path}")
            continue
        im = load_rgb(path, target_size)
        loaded[key] = im
        q = 95 if key in ("normal", "xray_normal", "aero_normal", "depth", "roughness", "car_mask") else 92
        im.save(os.path.join(OUT_DIR, f"{key}.jpg"), quality=q, subsampling=0)
        print(f"Saved {key}.jpg")

    base_np = np.asarray(loaded["base_blue"], dtype=np.float32)
    mask_np = np.asarray(loaded["car_mask"].convert("L"), dtype=np.float32) / 255.0
    car_mask = np.clip((mask_np - 0.12) / 0.76, 0.0, 1.0)
    yy, xx = np.mgrid[0:target_h, 0:target_w]
    yn, xn = yy / float(target_h), xx / float(target_w)

    # 1) Wheel mask (both rear-left & front-left rims + calipers inside exact tire footprint)
    wc = np.asarray(loaded["wheels_carbon"], dtype=np.float32)
    wg = np.asarray(loaded["wheels_gold"], dtype=np.float32)
    diff_w = np.maximum(np.mean(np.abs(wc - base_np), axis=-1), np.mean(np.abs(wg - base_np), axis=-1))
    # Two clean elliptical wheel ROIs based on visual inspection of base_blue
    # Rear wheel center ~ (0.483, 0.675), rx~0.068, ry~0.145
    # Front wheel center ~ (0.822, 0.635), rx~0.048, ry~0.115
    d_rear = ((xn - 0.483) / 0.068) ** 2 + ((yn - 0.675) / 0.142) ** 2
    d_front = ((xn - 0.822) / 0.050) ** 2 + ((yn - 0.638) / 0.116) ** 2
    roi_wheels = (d_rear <= 1.0) | (d_front <= 1.0)
    # Soft elliptical wheel mask combined with diff (so rims + calipers are 100% solid and tire outer rubber blends cleanly!)
    ellip_soft = np.maximum(
        np.clip((1.0 - np.sqrt(d_rear)) / 0.18, 0.0, 1.0),
        np.clip((1.0 - np.sqrt(d_front)) / 0.18, 0.0, 1.0),
    )
    w_diff = np.clip((diff_w - 6.0) / 14.0, 0.0, 1.0) * roi_wheels
    w_comb = np.maximum(w_diff, ellip_soft * 0.92) * car_mask
    w_im = Image.fromarray((w_comb * 255).astype(np.uint8))
    w_im = w_im.filter(ImageFilter.MaxFilter(7)).filter(ImageFilter.MinFilter(5)).filter(ImageFilter.GaussianBlur(2.2))
    wheel_mask = np.clip(np.asarray(w_im, dtype=np.float32) / 255.0, 0.0, 1.0) * car_mask
    print(f"wheel_mask coverage: {wheel_mask.mean()*100:.2f}%")

    # 2) Track Aero & Burnt Titanium Exhaust mask
    # Use BOTH color diff AND normal-map geometry diff so we capture the carbon wing/struts/exhaust
    # with ZERO blue rear-deck paint bleed onto Carbon or Silver editions!
    at = np.asarray(loaded["aero_track"], dtype=np.float32)
    an = np.asarray(loaded["aero_normal"], dtype=np.float32)
    bn = np.asarray(loaded["normal"], dtype=np.float32)
    diff_a = np.mean(np.abs(at - base_np), axis=-1)
    diff_an = np.mean(np.abs(an - bn), axis=-1)

    # Detect blue paint pixels on aero_track so we never bleed blue rear-deck paint onto silver/carbon
    at_blue_paint = (at[..., 2] - at[..., 0] > 26.0) & (yn > 0.38) & (yn < 0.56) & (car_mask > 0.5)

    roi_wing = (xn > 0.11) & (xn < 0.43) & (yn > 0.28) & (yn < 0.53)
    roi_exhaust = (xn > 0.11) & (xn < 0.37) & (yn > 0.59) & (yn < 0.78)

    # Wing/struts: strong normal difference OR (above car silhouette & color diff)
    wing_geom = np.clip((diff_an - 14.0) / 22.0, 0.0, 1.0) * roi_wing
    wing_sky = np.clip((diff_a - 7.0) / 14.0, 0.0, 1.0) * roi_wing * (1.0 - car_mask * 0.85)
    a_wing_raw = np.maximum(wing_geom, wing_sky) * (~at_blue_paint)

    # Exhaust & lower diffuser strakes (dark carbon & burnt titanium, zero blue body panel)
    a_exh_raw = np.clip((diff_a - 6.0) / 14.0, 0.0, 1.0) * roi_exhaust * (yn > 0.60)
    a_raw = np.maximum(a_wing_raw, a_exh_raw)
    a_im = Image.fromarray((a_raw * 255).astype(np.uint8))
    a_im = a_im.filter(ImageFilter.MaxFilter(5)).filter(ImageFilter.MinFilter(3)).filter(ImageFilter.GaussianBlur(1.4))
    aero_mask = np.clip(np.asarray(a_im, dtype=np.float32) / 255.0 * 1.25, 0.0, 1.0) * (~at_blue_paint)
    aero_mask = aero_mask * (1.0 - wheel_mask)
    print(f"aero_mask coverage: {aero_mask.mean()*100:.2f}%")

    # Wing-only silhouette above car (expands car alpha mask when track wing is deployed!)
    wing_above = aero_mask * (1.0 - car_mask) * (yn < 0.50)
    car_mask_track = np.clip(np.maximum(car_mask, wing_above), 0.0, 1.0)

    # 3) W16 Mechanical Cutaway mask: use normal-map diff + color diff, exclude blue outer skin & wheels!
    xw = np.asarray(loaded["xray_w16"], dtype=np.float32)
    xn_map = np.asarray(loaded["xray_normal"], dtype=np.float32)
    diff_x = np.mean(np.abs(xw - base_np), axis=-1)
    diff_xn = np.mean(np.abs(xn_map - bn), axis=-1)
    xw_blue_skin = (xw[..., 2] - xw[..., 0] > 28.0) & (xw[..., 2] > 55.0)
    roi_xray = (xn > 0.18) & (xn < 0.56) & (yn > 0.37) & (yn < 0.72)
    x_raw = np.maximum(
        np.clip((diff_x - 14.0) / 22.0, 0.0, 1.0),
        np.clip((diff_xn - 18.0) / 26.0, 0.0, 1.0),
    ) * roi_xray * car_mask * (~xw_blue_skin)
    x_im = Image.fromarray((x_raw * 255).astype(np.uint8))
    x_im = x_im.filter(ImageFilter.MaxFilter(7)).filter(ImageFilter.MinFilter(5)).filter(ImageFilter.GaussianBlur(2.0))
    xray_mask = np.clip(np.asarray(x_im, dtype=np.float32) / 255.0 * 1.25, 0.0, 1.0) * car_mask
    # Keep swappable wheels cleanly on top of the cutaway engine bay
    xray_mask = xray_mask * (1.0 - wheel_mask)
    print(f"xray_mask coverage: {xray_mask.mean()*100:.2f}%")

    # 4) Emissive Red LED Blade mask
    r, g, b = base_np[..., 0], base_np[..., 1], base_np[..., 2]
    roi_led = (xn > 0.125) & (xn < 0.375) & (yn > 0.515) & (yn < 0.585)
    redness = (r - np.maximum(g, b)) / 255.0
    led_raw = np.clip((redness - 0.14) / 0.25, 0.0, 1.0) * roi_led
    led_im = Image.fromarray((led_raw * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(1.4))
    emissive_mask = np.asarray(led_im, dtype=np.float32) / 255.0
    print(f"emissive_mask coverage: {emissive_mask.mean()*100:.3f}%")

    # Save packed RGBA mask textures for zero-overhead WebGL sampling:
    # masks_a.png: R=car_mask, G=wheel_mask, B=aero_mask, A=emissive_mask
    # masks_b.png: R=car_mask_track, G=xray_mask, B=wing_above, A=255
    def u8(a): return np.clip(a * 255.0, 0, 255).astype(np.uint8)
    Image.fromarray(np.stack([u8(car_mask), u8(wheel_mask), u8(aero_mask), u8(emissive_mask)], axis=-1), mode="RGBA").save(
        os.path.join(OUT_DIR, "masks_a.png")
    )
    Image.fromarray(np.stack([u8(car_mask_track), u8(xray_mask), u8(wing_above), np.full((target_h, target_w), 255, dtype=np.uint8)], axis=-1), mode="RGBA").save(
        os.path.join(OUT_DIR, "masks_b.png")
    )

    # Also build a single visual debug sheet verifying ALL masks + a full combo test (Carbon + Gold Wheels + Track Aero + W16 X-Ray!)
    pc = np.asarray(loaded["paint_carbon"], dtype=np.float32)
    combo = pc.copy()
    wm3 = wheel_mask[..., None]
    am3 = aero_mask[..., None]
    xm3 = xray_mask[..., None]
    combo = combo * (1.0 - wm3) + wg * wm3
    combo = combo * (1.0 - am3) + at * am3
    combo_xray = combo * (1.0 - xm3) + xw * xm3

    # Overlay mask colors on base for alignment check
    viz = base_np * 0.45
    viz[..., 0] = np.clip(viz[..., 0] + wheel_mask * 190, 0, 255)
    viz[..., 1] = np.clip(viz[..., 1] + aero_mask * 200, 0, 255)
    viz[..., 2] = np.clip(viz[..., 2] + xray_mask * 210, 0, 255)

    # Make 2x2 verification sheet
    def thumb(arr):
        return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8)).resize((960, 540), Image.Resampling.LANCZOS)

    sheet = Image.new("RGB", (1920, 1080))
    sheet.paste(thumb(viz), (0, 0))
    sheet.paste(thumb(combo), (960, 0))
    sheet.paste(thumb(combo_xray), (0, 540))
    if "xray_normal" in loaded:
        sheet.paste(thumb(np.asarray(loaded["xray_normal"], dtype=np.float32)), (960, 540))
    verify_path = os.path.join(VERIFY_DIR, "masks_and_combo_verify.jpg")
    sheet.save(verify_path, quality=92)
    print(f"Verification sheet saved to: {verify_path}")

if __name__ == "__main__":
    main(sys.argv[1])
