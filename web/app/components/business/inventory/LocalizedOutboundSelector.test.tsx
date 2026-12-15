import {
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';

import {
  afterEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import LocalizedOutboundSelector from './LocalizedOutboundSelector';

import LocalizedOutboundPreparation from './LocalizedOutboundPreparation';

import {
  buildOutboundSelection,
  type OutboundCapability,
  type OutboundPosition,
  type OutboundSource,
} from './localized-outbound-selection';

const capability: OutboundCapability = {
  enabled: true,
  warehouses: [
    {
      id: 'warehouse-1',
      name: 'Hermosillo',
    },
    {
      id: 'warehouse-2',
      name: 'Nogales',
    },
  ],
};

const first: OutboundPosition = {
  id: 'position-1',
  productId: 'product-1',
  productName: 'Catéter',
  warehouseId: 'warehouse-1',
  storageLocationName: 'A-01',
  lotNumber: 'LT-001',
  expirationDate: '2028-06-30',
  quantity: 24,
  revision: 7,
  eligible: true,
};

const second: OutboundPosition = {
  ...first,
  id: 'position-2',
  storageLocationName: 'A-02',
  lotNumber: 'LT-002',
  quantity: 24,
  revision: 3,
};

const foreign: OutboundPosition = {
  ...first,
  id: 'position-3',
  warehouseId: 'warehouse-2',
  storageLocationName: 'B-01',
  lotNumber: 'LT-003',
};

const positions = [
  first,
  second,
  foreign,
];

const sources: OutboundSource[] = [
  {
    positionId: first.id,
    quantity: 6,
    expectedRevision: 7,
  },
  {
    positionId: second.id,
    quantity: 4,
    expectedRevision: 3,
  },
];

const requirements = [
  {
    productId: 'product-1',
    quantity: 10,
  },
];

function build(
  selected: OutboundSource[] = sources,
  available = positions,
) {
  return buildOutboundSelection(
    capability,
    'warehouse-1',
    available,
    selected,
    requirements,
  );
}

function selectorProps() {
  return {
    capability,
    positions,
    requirements,
    value: {
      warehouseId: 'warehouse-1',
      sources,
    },
    onChange: vi.fn(),
  };
}

describe('INV-V2-09 outbound selection contract', () => {
  it('builds an exact multi-position allocation', () => {
    expect(build()).toEqual({
      warehouseId: 'warehouse-1',
      allocations: [
        {
          productId: 'product-1',
          sources,
        },
      ],
    });
  });

  it('rejects missing capability', () => {
    expect(
      buildOutboundSelection(
        null,
        'warehouse-1',
        positions,
        sources,
        requirements,
      ),
    ).toBeNull();
  });

  it('rejects unauthorized warehouses', () => {
    expect(
      buildOutboundSelection(
        capability,
        'warehouse-unknown',
        positions,
        sources,
        requirements,
      ),
    ).toBeNull();
  });

  it('rejects duplicate sources', () => {
    expect(
      build([sources[0], sources[0]]),
    ).toBeNull();
  });

  it('rejects duplicate position records', () => {
    expect(
      build(sources, [...positions, first]),
    ).toBeNull();
  });

  it('rejects cross-warehouse allocation', () => {
    expect(
      build([
        sources[0],
        {
          positionId: foreign.id,
          quantity: 4,
          expectedRevision: foreign.revision,
        },
      ]),
    ).toBeNull();
  });

  it('rejects unavailable positions', () => {
    expect(
      build(sources, [
        {
          ...first,
          eligible: false,
        },
        second,
        foreign,
      ]),
    ).toBeNull();
  });

  it('rejects stale revisions', () => {
    expect(
      build(sources, [
        {
          ...first,
          revision: 8,
        },
        second,
        foreign,
      ]),
    ).toBeNull();
  });

  it.each([
    -1,
    0,
    1.5,
    25,
    2147483648,
  ])('rejects invalid quantity %s', (quantity) => {
    expect(
      build([
        {
          ...sources[0],
          quantity,
        },
        sources[1],
      ]),
    ).toBeNull();
  });

  it('rejects incomplete product allocation', () => {
    expect(
      build([sources[0]]),
    ).toBeNull();
  });

  it('rejects allocation for unexpected products', () => {
    expect(
      build(sources, [
        first,
        {
          ...second,
          productId: 'product-2',
        },
        foreign,
      ]),
    ).toBeNull();
  });
});

describe('INV-V2-09 LocalizedOutboundSelector', () => {
  afterEach(cleanup);

  it('fails closed when capability is missing', () => {
    render(
      <LocalizedOutboundSelector
        {...selectorProps()}
        capability={null}
      />,
    );

    expect(
      screen.getByText(
        /aún no están habilitadas/i,
      ),
    ).toBeTruthy();

    expect(
      screen.queryByRole('combobox'),
    ).toBeNull();

    expect(
      screen.queryByRole('spinbutton'),
    ).toBeNull();

    expect(
      screen.queryByText('LT-001'),
    ).toBeNull();
  });

  it('shows only positions from the selected warehouse', () => {
    render(
      <LocalizedOutboundSelector
        {...selectorProps()}
      />,
    );

    expect(
      screen.getByText('LT-001'),
    ).toBeTruthy();

    expect(
      screen.getByText('LT-002'),
    ).toBeTruthy();

    expect(
      screen.queryByText('LT-003'),
    ).toBeNull();

    expect(
      screen.getByText(
        'Asignación completa y válida.',
      ),
    ).toBeTruthy();
  });

  it('clears allocations when changing warehouse', () => {
    const props = selectorProps();

    render(
      <LocalizedOutboundSelector
        {...props}
      />,
    );

    fireEvent.change(
      screen.getByRole('combobox', {
        name: 'Almacén de origen',
      }),
      {
        target: {
          value: 'warehouse-2',
        },
      },
    );

    expect(props.onChange)
      .toHaveBeenCalledWith({
        warehouseId: 'warehouse-2',
        sources: [],
      });
  });

  it('preserves the selected revision when editing quantity', () => {
    const props = selectorProps();

    render(
      <LocalizedOutboundSelector
        {...props}
      />,
    );

    fireEvent.change(
      screen.getByRole('spinbutton', {
        name: /posición position-1/i,
      }),
      {
        target: {
          value: '8',
        },
      },
    );

    expect(props.onChange)
      .toHaveBeenCalledWith({
        warehouseId: 'warehouse-1',
        sources: [
          sources[1],
          {
            positionId: first.id,
            quantity: 8,
            expectedRevision: 7,
          },
        ],
      });
  });

  it('blocks stale allocations after a stock refresh', () => {
    const props = selectorProps();

    const view = render(
      <LocalizedOutboundSelector
        {...props}
      />,
    );

    view.rerender(
      <LocalizedOutboundSelector
        {...props}
        positions={[
          {
            ...first,
            revision: 8,
          },
          second,
          foreign,
        ]}
      />,
    );

    const input = screen.getByRole(
      'spinbutton',
      {
        name: /posición position-1/i,
      },
    ) as HTMLInputElement;

    expect(input.disabled).toBe(true);

    expect(
      screen.getByText(
        /Existencia modificada/i,
      ),
    ).toBeTruthy();

    expect(
      screen.queryByText(
        'Asignación completa y válida.',
      ),
    ).toBeNull();

    expect(props.onChange)
      .not.toHaveBeenCalled();
  });

  it('does not expose positions after warehouse revocation', () => {
    render(
      <LocalizedOutboundSelector
        {...selectorProps()}
        capability={{
          enabled: true,
          warehouses: [
            capability.warehouses[1],
          ],
        }}
      />,
    );

    expect(
      screen.getByText(
        /ya no está autorizado/i,
      ),
    ).toBeTruthy();

    expect(
      screen.queryByText('LT-001'),
    ).toBeNull();

    expect(
      screen.queryByRole('spinbutton'),
    ).toBeNull();
  });

  it('blocks editing while loading', () => {
    render(
      <LocalizedOutboundSelector
        {...selectorProps()}
        loading
      />,
    );

    const warehouse = screen.getByRole(
      'combobox',
    ) as HTMLSelectElement;

    expect(warehouse.disabled).toBe(true);

    expect(
      screen.queryByRole('spinbutton'),
    ).toBeNull();

    expect(
      screen.queryByText(
        'Asignación completa y válida.',
      ),
    ).toBeNull();
  });

  it('allows explicitly clearing allocations', () => {
    const props = selectorProps();

    render(
      <LocalizedOutboundSelector
        {...props}
      />,
    );

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Limpiar selección',
      }),
    );

    expect(props.onChange)
      .toHaveBeenCalledWith({
        warehouseId: 'warehouse-1',
        sources: [],
      });
  });

  it('keeps the operational preparation disabled', () => {
    render(
      <LocalizedOutboundPreparation
        requirements={requirements}
      />,
    );

    expect(
      screen.getByText(
        /aún no están habilitadas/i,
      ),
    ).toBeTruthy();

    expect(
      screen.queryByRole('combobox'),
    ).toBeNull();

    expect(
      screen.queryByRole('spinbutton'),
    ).toBeNull();

    expect(
      screen.queryByRole('button'),
    ).toBeNull();
  });
});
