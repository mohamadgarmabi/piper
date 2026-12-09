import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { semver } from '../src/index.js';

describe('semver', () => {
  it('parses and rejects', () => {
    assert.deepEqual(semver.parse('1.2.3-beta.1+build.5'), { major: 1, minor: 2, patch: 3, prerelease: ['beta', 1], build: ['build', '5'] });
    assert.equal(semver.parse('1.2'), null);
    assert.equal(semver.parse('01.2.3'), null);
  });

  it('orders by precedence (SemVer 2.0.0 §11)', () => {
    const ordered = ['1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0'];
    assert.deepEqual(semver.sort([...ordered].reverse()), ordered);
    assert.equal(semver.compare('1.0.0+a', '1.0.0+b'), 0);
  });

  it('bumps', () => {
    assert.equal(semver.inc('2.3.1', 'patch'), '2.3.2');
    assert.equal(semver.inc('2.3.1', 'minor'), '2.4.0');
    assert.equal(semver.inc('2.4.0', 'major'), '3.0.0');
    assert.equal(semver.inc('2.4.0', 'premajor'), '3.0.0-next.0');
    assert.equal(semver.inc('3.0.0-next.0', 'prerelease'), '3.0.0-next.1');
    assert.equal(semver.inc('3.0.0-next.1', 'major'), '3.0.0');
    assert.equal(semver.inc('2.4.0', 'prerelease', 'rc'), '2.4.1-rc.0');
  });

  const cases: [string, string, boolean][] = [
    ['2.4.0', '2.4.0', true],
    ['2.4.1', '2.4.0', false],
    ['2.9.9', '^2.3.1', true],
    ['3.0.0', '^2.3.1', false],
    ['0.2.5', '^0.2.3', true],
    ['0.3.0', '^0.2.3', false],
    ['0.0.4', '^0.0.3', false],
    ['2.3.9', '~2.3.1', true],
    ['2.4.0', '~2.3.1', false],
    ['1.7.0', '1.x', true],
    ['2.0.0', '1.x', false],
    ['1.5.0', '>=1.2.0 <2.0.0', true],
    ['2.0.0', '>=1.2.0 <2.0.0', false],
    ['3.1.0', '^1.0.0 || ^3.0.0', true],
    ['1.5.0', '1.2.3 - 1.9.0', true],
    ['1.9.1', '1.2.3 - 1.9.0', false],
    ['5.0.0', '*', true],
    // prereleases only match when opted in on the same tuple
    ['3.0.0-next.1', '^2.0.0', false],
    ['3.0.0-next.1', '*', false],
    ['3.0.0-next.2', '^3.0.0-next.1', true],
    ['3.1.0-next.0', '^3.0.0-next.1', false],
    ['3.0.0', '^3.0.0-next.1', true],
  ];
  for (const [v, r, expected] of cases) {
    it(`${v} ${expected ? 'satisfies' : 'does not satisfy'} ${r}`, () => assert.equal(semver.satisfies(v, r), expected));
  }

  it('maxSatisfying and breaking detection', () => {
    assert.equal(semver.maxSatisfying(['2.3.1', '2.4.0', '3.0.0'], '^2'), '2.4.0');
    assert.equal(semver.maxSatisfying(['1.0.0'], '^2'), null);
    assert.equal(semver.isBreaking('2.4.0', '3.0.0'), true);
    assert.equal(semver.isBreaking('2.3.1', '2.4.0'), false);
    assert.equal(semver.isBreaking('0.2.0', '0.3.0'), true);
    assert.equal(semver.isBreaking('3.0.0', '2.4.0'), false);
  });

  it('rejects invalid ranges', () => {
    assert.equal(semver.validRange('^2.x'), true);
    assert.equal(semver.validRange('not-a-range'), false);
  });
});
