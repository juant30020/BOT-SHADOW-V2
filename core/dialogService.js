'use strict';

function createDialogService({ identity = 'SHADOW' } = {}) {
  function render(type, detail, options = {}) {
    const text = String(detail || '').trim();
    const prefix = options.personality === 'purga' ? 'LA PURGA' : identity;
    const labels = {
      processing: 'Solicitud recibida',
      result: 'Resultado',
      error: 'Operación no completada',
      permission: 'Permiso requerido',
      config: 'Configuración necesaria',
      confirmation: 'Confirmación requerida',
      warning: 'Advertencia',
      notification: 'Notificación',
    };
    if (!text) return `[ ${prefix} ]`;
    return `[ ${prefix} · ${labels[type] || 'Respuesta'} ]\n${text}`;
  }
  return { render };
}

const dialogService = createDialogService();
module.exports = { createDialogService, dialogService };
