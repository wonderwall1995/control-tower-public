"""Generate an evenly covered, deterministic, seamless feather arrangement.

Only the SVG placements and its CSS repeat size are changed. Overlap is estimated
from the actual feather silhouette on a 2px raster, excluding its decorative stem.
"""
import math
from pathlib import Path
import random
import re

ROOT = Path(__file__).resolve().parents[1]
WIDTH, HEIGHT, COUNT, SCALE, PIXEL = 244, 640, 120, 0.4, 2
COLS, ROWS = WIDTH // PIXEL, HEIGHT // PIXEL
CURVES = [
    [(45, 174), (33, 156), (10, 137), (6, 105)],
    [(6, 105), (-2, 65), (14, 21), (42, 3)],
    [(42, 3), (71, 16), (91, 55), (87, 91)],
    [(87, 91), (85, 130), (60, 151), (45, 174)],
]
OUTLINE = []
for curve in CURVES:
    for sample in range(16):
        t = sample / 16
        u = 1 - t
        OUTLINE.append(tuple(
            u**3 * curve[0][axis] + 3*u*u*t * curve[1][axis]
            + 3*u*t*t * curve[2][axis] + t**3 * curve[3][axis]
            for axis in (0, 1)
        ))


def silhouette(placement):
    x, y, angle = placement
    c, s = math.cos(math.radians(angle)), math.sin(math.radians(angle))
    polygon = [(
        (x + SCALE*((px-45)*c - (py-95)*s)) / PIXEL,
        (y + SCALE*((px-45)*s + (py-95)*c)) / PIXEL,
    ) for px, py in OUTLINE]
    mask = 0
    for row in range(math.floor(min(y for _, y in polygon)), math.ceil(max(y for _, y in polygon))):
        scan = row + 0.5
        crossings = []
        for index, (x1, y1) in enumerate(polygon):
            x2, y2 = polygon[(index + 1) % len(polygon)]
            if (y1 <= scan < y2) or (y2 <= scan < y1):
                crossings.append(x1 + (scan-y1)*(x2-x1)/(y2-y1))
        crossings.sort()
        for left, right in zip(crossings[::2], crossings[1::2]):
            start, end = math.ceil(left-0.5), math.ceil(right-0.5)
            length = end - start
            if length <= 0:
                continue
            start %= COLS
            first = min(length, COLS-start)
            mask |= ((1 << first)-1) << ((row % ROWS)*COLS+start)
            if length > first:
                mask |= ((1 << (length-first))-1) << ((row % ROWS)*COLS)
    return mask


def quality(mask, other_masks, occupied):
    area = mask.bit_count()
    penalty = 0.0
    for other in other_masks:
        overlap = (mask & other).bit_count()
        excess = max(0, overlap - 0.2*min(area, other.bit_count()))
        penalty += excess*excess / area
    return (mask & ~occupied).bit_count() - 3.0*penalty


def main():
    rng = random.Random(1208)
    placements = [
        ((col+0.5)*WIDTH/6 + rng.uniform(-3, 3),
         (row+0.5)*HEIGHT/20 + rng.uniform(-3, 3), rng.uniform(-180, 180))
        for row in range(20) for col in range(6)
    ]
    masks = [silhouette(p) for p in placements]
    for step in range(9000):
        index = rng.randrange(COUNT)
        others = masks[:index] + masks[index+1:]
        occupied = 0
        for mask in others:
            occupied |= mask
        x, y, angle = placements[index]
        progress = step/9000
        distance = 12*(1-progress) + 2
        candidate = ((x+rng.uniform(-distance, distance)) % WIDTH,
                     (y+rng.uniform(-distance, distance)) % HEIGHT,
                     angle+rng.uniform(-30, 30)*(1-progress+0.15))
        candidate_mask = silhouette(candidate)
        delta = quality(candidate_mask, others, occupied) - quality(masks[index], others, occupied)
        temperature = 2.5*(1-progress) + 0.02
        if delta >= 0 or rng.random() < math.exp(max(-700, delta/temperature)):
            placements[index], masks[index] = candidate, candidate_mask
    occupied = 0
    for mask in masks:
        occupied |= mask
    area_sum = sum(mask.bit_count() for mask in masks)
    print(f'Base feathers: {COUNT}; tile: {WIDTH}x{HEIGHT}px; scale: {SCALE}')
    print(f'Estimated silhouette coverage: {occupied.bit_count()/(COLS*ROWS):.1%}')
    print(f'Estimated redundant area / total feather area: {1-occupied.bit_count()/area_sum:.1%}')
    pairwise = [
        (masks[i] & masks[j]).bit_count() / min(masks[i].bit_count(), masks[j].bit_count())
        for i in range(COUNT) for j in range(i) if masks[i] & masks[j]
    ]
    print(f'Overlapping pairs: mean {sum(pairwise)/len(pairwise):.1%}; max {max(pairwise):.1%}')
    rng.shuffle(placements)
    uses = []
    for x, y, angle in placements:
        for dx in (-WIDTH, 0, WIDTH):
            for dy in (-HEIGHT, 0, HEIGHT):
                cx, cy = x+dx, y+dy
                if -45 < cx < WIDTH+45 and -45 < cy < HEIGHT+45:
                    uses.append(f'  <use href="#feather" transform="translate({cx:.2f} {cy:.2f}) rotate({angle:.1f}) scale(.4) translate(-45 -95)"/>')
    svg = ROOT / 'packages/web/src/assets/peacock-feathers.svg'
    source = svg.read_text(encoding='utf-8')
    source = re.sub(r'height="\d+" viewBox="0 0 244 \d+"', f'height="{HEIGHT}" viewBox="0 0 244 {HEIGHT}"', source, count=1)
    source = source[:source.index('  <use href="#feather"')] + '\n'.join(uses) + '\n</svg>\n'
    svg.write_text(source, encoding='utf-8')
    css = ROOT / 'packages/web/src/style.css'
    css.write_text(re.sub(r'/ 244px \d+px', f'/ 244px {HEIGHT}px', css.read_text(encoding='utf-8')), encoding='utf-8')
    print(f'SVG instances including seam copies: {len(uses)}')


if __name__ == '__main__':
    main()
