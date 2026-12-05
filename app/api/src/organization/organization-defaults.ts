export function defaultOrganization() {
  return {
    create: {
      code: 'PRINCIPAL',
      name: 'Sucursal principal',
      warehouses: {
        create: { code: 'GENERAL', name: 'Almacén general' },
      },
    },
  };
}
