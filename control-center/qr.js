'use strict';

// Matriz QR para dibujarla en el panel. Reutiliza el generador que ya trae qrcode-terminal.
const QRCode = require('qrcode-terminal/vendor/QRCode');
const LEVEL = require('qrcode-terminal/vendor/QRCode/QRErrorCorrectLevel');

/** { size, path }: un trazado SVG con cada módulo oscuro como un cuadrado de lado 1. */
function qrPath(text) {
  const qr = new QRCode(-1, LEVEL.M);
  qr.addData(String(text));
  qr.make();
  const size = qr.getModuleCount();
  let path = '';
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      if (!qr.isDark(row, col)) continue;
      let run = 1;
      while (col + run < size && qr.isDark(row, col + run)) run++;
      path += `M${col} ${row}h${run}v1h-${run}z`;
      col += run - 1;
    }
  }
  return { size, path };
}

module.exports = { qrPath };
