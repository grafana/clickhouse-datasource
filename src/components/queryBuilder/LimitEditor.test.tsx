import React from 'react';
import { render, fireEvent } from '@testing-library/react';
import { LimitEditor } from './LimitEditor';
import { selectors } from 'selectors';

describe('LimitEditor', () => {
  it('should render', () => {
    const result = render(<LimitEditor limit={10} onLimitChange={() => {}} />);
    expect(result.container.firstChild).not.toBeNull();
  });

  it('should call onLimitChange when limit is changed', () => {
    const onLimitChange = jest.fn();
    const result = render(<LimitEditor limit={10} onLimitChange={onLimitChange} />);
    expect(result.container.firstChild).not.toBeNull();

    const limitInput = result.getByTestId(selectors.components.QueryBuilder.LimitEditor.input);
    expect(limitInput).toBeInTheDocument();
    fireEvent.change(limitInput, { target: { value: 5 } });
    fireEvent.blur(limitInput);
    expect(limitInput).toHaveValue(5);
    expect(onLimitChange).toHaveBeenCalledTimes(1);
    expect(onLimitChange).toHaveBeenCalledWith(5);
  });

  it('follows a limit changed from outside the input', () => {
    // For example a query picked from query history, which reaches the builder through setAllOptions.
    const result = render(<LimitEditor limit={10} onLimitChange={() => {}} />);
    const limitInput = result.getByTestId(selectors.components.QueryBuilder.LimitEditor.input);

    result.rerender(<LimitEditor limit={250} onLimitChange={() => {}} />);

    expect(limitInput).toHaveValue(250);
  });

  it('rounds a fractional limit down to a whole number', () => {
    const onLimitChange = jest.fn();
    const result = render(<LimitEditor limit={10} onLimitChange={onLimitChange} />);
    const limitInput = result.getByTestId(selectors.components.QueryBuilder.LimitEditor.input);

    fireEvent.change(limitInput, { target: { value: '12.7' } });
    fireEvent.blur(limitInput);

    expect(onLimitChange).toHaveBeenCalledWith(12);
    expect(limitInput).toHaveValue(12);
  });

  it('stores 0 (no limit) for an emptied input instead of NaN', () => {
    const onLimitChange = jest.fn();
    const result = render(<LimitEditor limit={10} onLimitChange={onLimitChange} />);
    const limitInput = result.getByTestId(selectors.components.QueryBuilder.LimitEditor.input);

    fireEvent.change(limitInput, { target: { value: '' } });
    fireEvent.blur(limitInput);

    expect(onLimitChange).toHaveBeenCalledWith(0);
  });
});
