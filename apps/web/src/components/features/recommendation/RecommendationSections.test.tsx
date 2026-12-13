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

  it('shows our model, the market and the combined chance when the pick was blended', () => {
    renderWithProviders(
      <TheNumbers
        rec={demoRecommendation({
          estimatedProbability: '0.2600',
          modelProbability: '0.3000',
          marketProbability: '0.2200',
          blendedProbability: '0.2600',
          blendVersion: 'benter-blend-0.1.0',
          marginAdjustedProbability: '0.2200',
        })}
      />,
    );
    expect(screen.getByText('Our model 30%, market 22%, combined 26%')).toBeInTheDocument();
    expect(screen.getByText(/Our model and the market/)).toBeInTheDocument();
  });

  it('says when a pick was not combined with the market', () => {
    renderWithProviders(<TheNumbers rec={demoRecommendation()} />);
    expect(screen.getByText(/Not combined: this pick uses one estimate as it is/)).toBeInTheDocument();
  });
});
