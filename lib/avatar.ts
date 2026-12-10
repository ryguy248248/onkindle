export const avatarSize = 16;
export const avatarPalette = ["White", "Light gray", "Dark gray", "Black"];
export const blankAvatar = "0".repeat(avatarSize * avatarSize);

export function isAvatar(value: unknown): value is string {
  return typeof value === "string" && value.length === blankAvatar.length && !/[^0-3]/.test(value);
}

export function renderAvatar(avatar: string | null): string {
  const layers = ["", "", "", ""];
  if (isAvatar(avatar)) {
    for (let row = 0; row < avatarSize; row++) {
      for (let column = 0; column < avatarSize;) {
        const shade = Number(avatar[row * avatarSize + column]);
        const start = column++;
        while (column < avatarSize && avatar[row * avatarSize + column] === String(shade)) column++;
        if (shade) layers[shade] += `M${start} ${row}h${column - start}v1H${start}z`;
      }
    }
  } else {
    layers[3] = "M6 3h4v1h1v4h-1v1H6V8H5V4h1zM5 10h6v1h2v3H3v-3h2z";
  }

  return `<svg class="avatar" width="32" height="32" viewBox="0 0 16 16" shape-rendering="crispEdges" aria-hidden="true" focusable="false">${layers.map((path, shade) => path ? `<path class="shade-${shade}" d="${path}"/>` : "").join("")}</svg>`;
}
