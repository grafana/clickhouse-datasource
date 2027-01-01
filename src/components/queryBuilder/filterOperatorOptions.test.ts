import { FilterOperator } from 'types/queryBuilder';
import { getFilterOperatorsByType } from './filterOperatorOptions';

const operators = (type: string, isJSONType = false) =>
  getFilterOperatorsByType(type, isJSONType).map((option) => option.value);

describe('getFilterOperatorsByType', () => {
  it('offers the comparison operators for a number column', () => {
    expect(operators('UInt16')).toContain(FilterOperator.LessThan);
    expect(operators('UInt16')).not.toContain(FilterOperator.Like);
  });

  // An Enum column's type lists its values, which can have "int" in them.
  it("offers the string operators for an Enum column whose values have 'int' in them", () => {
    const type = "Enum8('internal' = 1, 'external' = 2)";
    expect(operators(type)).toEqual(expect.arrayContaining([FilterOperator.Equals, FilterOperator.Like]));
  });

  // A JSON column's type lists its typed paths, which can name a number type (`status UInt16`) or have
  // "int" in a path name (`http.endpoint`).
  it.each(['JSON(`status` UInt16)', 'JSON(max_dynamic_paths=256, `http.endpoint` String)'])(
    'offers the string operators for a path of a JSON column of type %s',
    (type) => {
      expect(operators(type, true)).toEqual(expect.arrayContaining([FilterOperator.Equals, FilterOperator.Like]));
      expect(operators(type, true)).not.toContain(FilterOperator.LessThan);
    }
  );
});
