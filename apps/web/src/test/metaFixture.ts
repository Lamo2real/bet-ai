/**
 * Test copy of the GET /v1/meta answer, typed against the generated schema so a drift in the
 * response shape fails `tsc`. Used only by tests; never imported by the app.
 *
 * Regenerate after the backend constants change (run from backend/):
 *   python -c "import json;from betai.api.routes.meta import build_meta;print(json.dumps(build_meta().model_dump(by_alias=True, mode='json'), indent=2))"
 * and paste the JSON below.
 */
import type { Meta } from '../api/types';

export const META_FIXTURE: Meta = {
  "defaultSettings": {
    "money": {
      "mode": "PAPER",
      "currency": "EUR",
      "stake": {
        "method": "FRACTIONAL_KELLY",
        "fixedAmount": "5.00",
        "percentOfBankroll": "1.00",
        "kellyFraction": "0.25",
        "roundTo": null
      },
      "limits": {
        "maxStakePerBet": "10.00",
        "maxStakePercentOfBankroll": "1.00",
        "maxOpenExposure": "50.00",
        "maxDailyLoss": "25.00",
        "maxBetsPerDay": 5
      },
      "globalStop": false
    },
    "picks": {
      "minConfidence": 60,
      "minExpectedValue": "0.05",
      "maxOddsMovement": "0.03",
      "maxRecommendationAgeMinutes": 30,
      "competitions": [],
      "markets": [
        "ANYTIME_GOALSCORER",
        "PLAYER_SHOTS",
        "PLAYER_SHOTS_ON_TARGET",
        "PLAYER_ASSIST",
        "PLAYER_PASSES",
        "PLAYER_TACKLES"
      ],
      "bookmakers": [],
      "strategies": {
        "position-mismatch": true,
        "defender-to-attacker": true,
        "advanced-full-back": true,
        "formation-change": false,
        "penalty-responsibility": true,
        "set-piece-responsibility": true,
        "expected-minutes-mismatch": true,
        "substitution-tactical-change": false,
        "opponent-weakness": true,
        "market-lag": true,
        "odds-comparison": true
      },
      "devigMethod": "SHIN",
      "minEdgeOverFair": "0.02",
      "oddsBands": {
        "shortUpTo": "3.00",
        "midUpTo": "6.00",
        "shortMultiplier": "1.00",
        "midMultiplier": "1.50",
        "longMultiplier": "2.00"
      },
      "maxOdds": null,
      "aiModel": null
    },
    "alerts": {
      "inApp": true,
      "minConfidenceToNotify": 60,
      "channels": {
        "email": {
          "enabled": false,
          "address": null
        },
        "push": {
          "enabled": false
        },
        "telegram": {
          "enabled": false,
          "chatId": null
        }
      },
      "triggers": {
        "newRecommendation": true,
        "lineupChange": true,
        "oddsMoved": true,
        "marketSuspended": true,
        "betResult": true,
        "feedFailure": true,
        "riskLimit": true
      }
    },
    "appearance": {
      "background": "STRIPES",
      "backgroundDim": 30,
      "glass": "FULL",
      "timeZone": "Europe/Stockholm",
      "textScale": 100,
      "motion": "SYSTEM",
      "oddsFormat": "DECIMAL"
    }
  },
  "settingsSections": [
    "money",
    "picks",
    "alerts",
    "appearance"
  ],
  "markets": [
    "ANYTIME_GOALSCORER",
    "PLAYER_SHOTS",
    "PLAYER_SHOTS_ON_TARGET",
    "PLAYER_ASSIST",
    "PLAYER_PASSES",
    "PLAYER_TACKLES"
  ],
  "positions": [
    {
      "key": "GK",
      "group": "GK"
    },
    {
      "key": "CB",
      "group": "DEF"
    },
    {
      "key": "LB",
      "group": "DEF"
    },
    {
      "key": "RB",
      "group": "DEF"
    },
    {
      "key": "LWB",
      "group": "DEF"
    },
    {
      "key": "RWB",
      "group": "DEF"
    },
    {
      "key": "DM",
      "group": "MID"
    },
    {
      "key": "CM",
      "group": "MID"
    },
    {
      "key": "AM",
      "group": "MID"
    },
    {
      "key": "LM",
      "group": "MID"
    },
    {
      "key": "RM",
      "group": "MID"
    },
    {
      "key": "LW",
      "group": "FWD"
    },
    {
      "key": "RW",
      "group": "FWD"
    },
    {
      "key": "SS",
      "group": "FWD"
    },
    {
      "key": "CF",
      "group": "FWD"
    },
    {
      "key": "ST",
      "group": "FWD"
    }
  ],
  "strategies": [
    {
      "key": "position-mismatch",
      "name": "Position mismatch",
      "plainDescription": "A player is picked to play somewhere different from his usual position, which can change what he does on the pitch.",
      "status": "IMPLEMENTED",
      "version": "1.0.0",
      "relevantMarkets": [
        "PLAYER_SHOTS",
        "PLAYER_SHOTS_ON_TARGET",
        "ANYTIME_GOALSCORER",
        "PLAYER_ASSIST",
        "PLAYER_PASSES",
        "PLAYER_TACKLES"
      ],
      "minExpectedValueFloor": "0.05"
    },
    {
      "key": "defender-to-attacker",
      "name": "Defender to attacker",
      "plainDescription": "A player who normally defends has been picked to play in attack. Bookmakers may still price him like a defender, so his odds to shoot or score could be too generous.",
      "status": "IMPLEMENTED",
      "version": "1.0.0",
      "relevantMarkets": [
        "PLAYER_SHOTS",
        "PLAYER_SHOTS_ON_TARGET",
        "ANYTIME_GOALSCORER",
        "PLAYER_ASSIST"
      ],
      "minExpectedValueFloor": "0.05"
    },
    {
      "key": "advanced-full-back",
      "name": "Advanced full-back",
      "plainDescription": "A full-back is told to push much further forward than usual, so he may cross, shoot or assist more.",
      "status": "IMPLEMENTED",
      "version": "1.0.0",
      "relevantMarkets": [
        "PLAYER_ASSIST",
        "PLAYER_SHOTS",
        "PLAYER_PASSES"
      ],
      "minExpectedValueFloor": "0.05"
    },
    {
      "key": "formation-change",
      "name": "Formation change",
      "plainDescription": "The team changes its shape (for example from four defenders to three), which changes the jobs of several players.",
      "status": "DESIGNED",
      "version": "0.1.0",
      "relevantMarkets": [
        "PLAYER_SHOTS",
        "PLAYER_PASSES",
        "PLAYER_TACKLES",
        "PLAYER_ASSIST"
      ],
      "minExpectedValueFloor": "0.05"
    },
    {
      "key": "penalty-responsibility",
      "name": "Penalty responsibility",
      "plainDescription": "The player who usually takes the penalties is missing, so someone else will take them. If that is this player, he has a better chance to score than usual.",
      "status": "IMPLEMENTED",
      "version": "1.0.0",
      "relevantMarkets": [
        "ANYTIME_GOALSCORER",
        "PLAYER_SHOTS_ON_TARGET"
      ],
      "minExpectedValueFloor": "0.05"
    },
    {
      "key": "set-piece-responsibility",
      "name": "Set-piece responsibility",
      "plainDescription": "Someone new takes the corners and free kicks, so he may get more assists and shots.",
      "status": "IMPLEMENTED",
      "version": "1.0.0",
      "relevantMarkets": [
        "PLAYER_ASSIST",
        "PLAYER_SHOTS",
        "PLAYER_SHOTS_ON_TARGET"
      ],
      "minExpectedValueFloor": "0.05"
    },
    {
      "key": "expected-minutes-mismatch",
      "name": "Expected-minutes mismatch",
      "plainDescription": "The player will probably play a lot more (or less) than the bookmaker seems to think.",
      "status": "IMPLEMENTED",
      "version": "1.1.0",
      "relevantMarkets": [
        "PLAYER_SHOTS",
        "PLAYER_SHOTS_ON_TARGET",
        "PLAYER_PASSES",
        "PLAYER_TACKLES",
        "ANYTIME_GOALSCORER"
      ],
      "minExpectedValueFloor": "0.05"
    },
    {
      "key": "substitution-tactical-change",
      "name": "Substitution or tactical change",
      "plainDescription": "During a match, a substitution or tactic switch changes a player's job. Needs fast live data, so it stays quiet until a live feed is connected.",
      "status": "IMPLEMENTED",
      "version": "1.0.0",
      "relevantMarkets": [
        "PLAYER_SHOTS",
        "PLAYER_SHOTS_ON_TARGET",
        "ANYTIME_GOALSCORER"
      ],
      "minExpectedValueFloor": "0"
    },
    {
      "key": "opponent-weakness",
      "name": "Opponent weakness",
      "plainDescription": "The other team lets in a lot exactly where this player usually plays, for example down the side a winger attacks. He may get more chances than usual.",
      "status": "IMPLEMENTED",
      "version": "1.1.0",
      "relevantMarkets": [
        "PLAYER_SHOTS",
        "PLAYER_SHOTS_ON_TARGET",
        "ANYTIME_GOALSCORER",
        "PLAYER_ASSIST"
      ],
      "minExpectedValueFloor": "0"
    },
    {
      "key": "market-lag",
      "name": "Market lag",
      "plainDescription": "Important news (like the official lineup) is out, but the bookmaker has not changed the price yet.",
      "status": "IMPLEMENTED",
      "version": "1.1.0",
      "relevantMarkets": [
        "ANYTIME_GOALSCORER",
        "PLAYER_SHOTS",
        "PLAYER_SHOTS_ON_TARGET",
        "PLAYER_ASSIST",
        "PLAYER_PASSES",
        "PLAYER_TACKLES"
      ],
      "minExpectedValueFloor": "0"
    },
    {
      "key": "odds-comparison",
      "name": "Odds comparison",
      "plainDescription": "Finds which connected bookmaker pays the most for the exact same bet.",
      "status": "IMPLEMENTED",
      "version": "1.1.0",
      "relevantMarkets": [
        "ANYTIME_GOALSCORER",
        "PLAYER_SHOTS",
        "PLAYER_SHOTS_ON_TARGET",
        "PLAYER_ASSIST",
        "PLAYER_PASSES",
        "PLAYER_TACKLES"
      ],
      "minExpectedValueFloor": "0"
    }
  ],
  "safeLimitRules": [
    {
      "path": "money.mode",
      "rule": "mode is LIVE",
      "kind": "equals",
      "threshold": "LIVE",
      "onlyWhen": null,
      "message": "LIVE mode uses real money. Bets you accept will really be placed. Are you sure?"
    },
    {
      "path": "money.limits.maxStakePerBet",
      "rule": "above 50",
      "kind": "greaterThan",
      "threshold": "50",
      "onlyWhen": null,
      "message": "Your biggest single bet would be {currency} {value}. That is a lot. Are you sure?"
    },
    {
      "path": "money.limits.maxStakePercentOfBankroll",
      "rule": "above 5 (percent)",
      "kind": "greaterThan",
      "threshold": "5",
      "onlyWhen": null,
      "message": "One bet could use up to {value}% of your money. A few losses in a row would hurt. Are you sure?"
    },
    {
      "path": "money.limits.maxOpenExposure",
      "rule": "above 250",
      "kind": "greaterThan",
      "threshold": "250",
      "onlyWhen": null,
      "message": "Up to {currency} {value} could be riding on open bets at once. Are you sure?"
    },
    {
      "path": "money.limits.maxDailyLoss",
      "rule": "above 100",
      "kind": "greaterThan",
      "threshold": "100",
      "onlyWhen": null,
      "message": "You could lose up to {currency} {value} in one day. Are you sure?"
    },
    {
      "path": "money.limits.maxBetsPerDay",
      "rule": "above 20",
      "kind": "greaterThan",
      "threshold": "20",
      "onlyWhen": null,
      "message": "{value} bets a day is a lot. Are you sure?"
    },
    {
      "path": "money.stake.percentOfBankroll",
      "rule": "above 5 (percent)",
      "kind": "greaterThan",
      "threshold": "5",
      "onlyWhen": {
        "path": "money.stake.method",
        "equals": "PERCENT_OF_BANKROLL"
      },
      "message": "Each bet would use {value}% of your money. A few losses in a row would hurt. Are you sure?"
    },
    {
      "path": "money.stake.kellyFraction",
      "rule": "above 0.5",
      "kind": "greaterThan",
      "threshold": "0.5",
      "onlyWhen": {
        "path": "money.stake.method",
        "equals": "FRACTIONAL_KELLY"
      },
      "message": "More than half Kelly makes your bets big and swingy if our estimates are a bit off. Are you sure?"
    },
    {
      "path": "money.globalStop",
      "rule": "switching the STOP BETTING switch off",
      "kind": "equals",
      "threshold": "false",
      "onlyWhen": null,
      "message": "Betting will be allowed again. Are you sure?"
    },
    {
      "path": "picks.minConfidence",
      "rule": "below 40",
      "kind": "lessThan",
      "threshold": "40",
      "onlyWhen": null,
      "message": "You would see picks we only trust {value} out of 100. Are you sure?"
    },
    {
      "path": "picks.minExpectedValue",
      "rule": "below 0.02",
      "kind": "lessThan",
      "threshold": "0.02",
      "onlyWhen": null,
      "message": "Picks with a tiny edge can easily be wrong. Are you sure?"
    },
    {
      "path": "picks.maxOddsMovement",
      "rule": "above 0.10",
      "kind": "greaterThan",
      "threshold": "0.10",
      "onlyWhen": null,
      "message": "Bets would go through even if the odds drop by more than 10%. Are you sure?"
    },
    {
      "path": "picks.minEdgeOverFair",
      "rule": "below 0.01",
      "kind": "lessThan",
      "threshold": "0.01",
      "onlyWhen": null,
      "message": "Picks that only just beat the fair price could easily be no better than fair. Are you sure?"
    }
  ],
  "aiModels": [
    {
      "provider": "ANTHROPIC",
      "id": "claude-fable-5-2",
      "displayName": "Claude Fable 5.2",
      "description": "Anthropic's most capable model. Slowest and dearest.",
      "legacy": false
    },
    {
      "provider": "ANTHROPIC",
      "id": "claude-fable-5-1",
      "displayName": "Claude Fable 5.1",
      "description": "The older Fable. Still served, costs more than 5.2.",
      "legacy": true
    },
    {
      "provider": "ANTHROPIC",
      "id": "claude-opus-5-5",
      "displayName": "Claude Opus 5.5",
      "description": "Very capable, about half the price of Fable.",
      "legacy": false
    },
    {
      "provider": "ANTHROPIC",
      "id": "claude-sonnet-5-5",
      "displayName": "Claude Sonnet 5.5",
      "description": "Fast and capable. A good everyday choice.",
      "legacy": false
    },
    {
      "provider": "ANTHROPIC",
      "id": "claude-haiku-5-5",
      "displayName": "Claude Haiku 5.5",
      "description": "The quickest and cheapest Claude. Shorter reads.",
      "legacy": false
    },
    {
      "provider": "OPENAI",
      "id": "gpt-6.3-astra",
      "displayName": "GPT-6.3 Astra",
      "description": "OpenAI's most capable model. Slowest and dearest.",
      "legacy": false
    },
    {
      "provider": "OPENAI",
      "id": "gpt-6.2-sol",
      "displayName": "GPT-6.2 Sol",
      "description": "Fast and capable. A good everyday choice.",
      "legacy": false
    },
    {
      "provider": "OPENAI",
      "id": "gpt-6.1-terra",
      "displayName": "GPT-6.1 Terra",
      "description": "Cheaper, for short and simple reads.",
      "legacy": false
    },
    {
      "provider": "OPENAI",
      "id": "gpt-6-luna",
      "displayName": "GPT-6 Luna",
      "description": "The quickest and cheapest GPT. Shorter reads.",
      "legacy": false
    }
  ],
  "aiProviders": [
    {
      "key": "ANTHROPIC",
      "name": "Anthropic (Claude)"
    },
    {
      "key": "OPENAI",
      "name": "OpenAI (GPT)"
    }
  ]
};
