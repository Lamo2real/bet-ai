import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { TheNumbers } from './RecommendationSections';
import { demoRecommendation } from '../testing/fixtures';
import { renderWithProviders } from '../testing/render';

describe('TheNumbers', () => {
  it('names the margin removal method next to the fair price', () => {
    renderWithProviders(<TheNumbers rec={demoRecommendation({ marginAdjustedProbability: '0.1763', devigMethod: 'SHIN' })} />);
    expect(screen.getByText(/\(margin removed with the Shin method\)/)).toBeInTheDocument();
  });

  it('says nothing about a method when there is no fair price', () => {
    renderWithProviders(<TheNumbers rec={demoRecommendation({ marginAdjustedProbability: null, devigMethod: null })} />);
    expect(screen.getByText(/Not available: we need prices for every possible result/)).toBeInTheDocument();
    expect(screen.queryByText(/margin removed with/)).not.toBeInTheDocument();
  });
});
