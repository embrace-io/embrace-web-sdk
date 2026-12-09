import * as chai from 'chai';
import { toUrlList } from './toUrlList.ts';

const { expect } = chai;

describe('toUrlList', () => {
  it('wraps a single string or RegExp', () => {
    expect(toUrlList('https://a.example')).to.deep.equal(['https://a.example']);
    expect(toUrlList(/a\.example/)).to.deep.equal([/a\.example/]);
  });

  it('keeps a list or undefined as given', () => {
    const list = ['x', /y/];
    expect(toUrlList(list)).to.equal(list);
    void expect(toUrlList(undefined)).to.be.undefined;
  });
});
