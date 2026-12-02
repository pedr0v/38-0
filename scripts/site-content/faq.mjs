// The questions and answers of /faq. The page and its FAQPage structured data both come from this
// list, so the two cannot drift. Answers are HTML; the structured data strips the tags.
// Placeholders such as {{collection:squads}} are filled from the game data by scripts/site-content.mjs.
export const FAQ_SECTIONS = [
  {
    title: 'The game',
    items: [
      {
        q: 'What is 38-0?',
        a: '38-0 is a football draft and simulation game. You draft a starting XI out of real squads from football history, choose a formation and a play style, and the game simulates a whole competition match by match. The aim is the perfect campaign: winning every game. The <a href="/how-to-play">how to play guide</a> covers it step by step.',
      },
      {
        q: 'What does the name 38-0 mean?',
        a: 'A 20-club league season has 38 matches. 38-0 is 38 wins and no draws or defeats, a record no club has ever posted. In cups the target is shorter (eight wins in the World Cup, 13 in the Copa Libertadores), but the idea is the same: win everything.',
      },
      {
        q: 'Is 38-0 free?',
        a: 'Yes. Eight of the twelve competitions are free to play solo, and so are the Daily Challenge and public multiplayer rooms. A ninth, the Copa Libertadores, is free to play solo until November 29, 2026. Free play shows ads. An optional membership removes the ads and adds extras, listed further down this page, among them the other solo competitions: the UEFA Euro, the two full seasons and, from November 30, 2026, the Copa Libertadores.',
      },
      {
        q: 'Do I need to install anything or create an account?',
        a: 'No. The game runs in the browser on a phone, tablet or computer, and solo play needs no account. A free account is only needed for multiplayer, for the leaderboards and to keep your Trophy Room across devices. There is also an iPhone app on the App Store that uses the same account.',
      },
      {
        q: 'Is 38-0 affiliated with any club, league or federation?',
        a: 'No. 38-0 is an independent fan project. It is not affiliated with FIFA, any league, club, player association or other football rights holder. The names of players, clubs and tournaments belong to their owners and appear for identification, historical and tribute purposes.',
      },
    ],
  },
  {
    title: 'Squads and players',
    items: [
      {
        q: 'How many squads are in the game?',
        a: 'The collection has {{collection:squads}} squads from {{collection:firstYear}} to {{collection:lastYear}}, clubs and national teams. Each one is a real team from a specific year, with its players of that season. The <a href="/historic-squads">historic squads guide</a> lists them by competition.',
      },
      {
        q: 'Are the players and squads real?',
        a: 'Yes. Every squad is a historical team: league champions and runners-up, cup winners, continental finalists, World Cup and Euro sides. Player ratings follow the historical consensus about each player in that season and are not inflated. A player can have different ratings in different years.',
      },
      {
        q: 'Which competitions can I play?',
        a: 'Twelve: Brasileirão, Copa Libertadores, Premier League, World Cup (Classic or 2026), Copa do Brasil, FA Cup, Champions League, Copa América, Club World Cup, UEFA Euro, Brazilian Season and English Season. The <a href="/competitions">competitions guide</a> explains the format of each.',
      },
      {
        q: 'I found a wrong player, squad or rating. How do I report it?',
        a: 'Write to <a href="mailto:pedro@38zero.com.br">pedro@38zero.com.br</a> with the squad, the player and, if you can, a source. The <a href="/contact">contact page</a> says what helps most in a report.',
      },
    ],
  },
  {
    title: 'Playing a campaign',
    items: [
      {
        q: 'How does the draft work?',
        a: 'The game offers eleven historic squads, one at a time, and you sign exactly one player from each. A player must fit an open position in your formation. The squads come from four strength pots in a fixed mix, so every draft has a few giants and a few minnows. You can re-roll a squad you do not like: three times in a Classic draft, once in an Encyclopedia draft.',
      },
      {
        q: 'What is the difference between Armchair boss and Manager?',
        a: 'An Armchair boss drafts a fixed XI and watches the campaign. A Manager drafts a 22-man squad, picks the team before every match and deals with fatigue, injuries, yellow and red cards and substitutions during the live match.',
      },
      {
        q: 'What are the Encyclopedia and Stars options?',
        a: 'Encyclopedia hides the ratings and the odds, so you draft from memory. Stars limits the draft to the strongest squads and, in a solo campaign of the Brasileirão, the Premier League, the Bundesliga, the Serie A, the Ligue 1, the Liga MX, the Argentine League, the Copa do Brasil, the FA Cup, the Copa América or the Club World Cup, draws your opponents from the strongest squads too. The two options can be combined. The 2026 editions of the World Cup and the Brasileirão have no Stars option in solo play.',
      },
      {
        q: 'My team was much stronger. Why did I draw or lose?',
        a: 'Because football does that. The score of each match is drawn from the expected goals of the two teams, and no team has a guaranteed win. In most competitions opponents also raise their game against you, home advantage counts, and every team has better and worse days. A stronger squad wins more often, never always.',
      },
      {
        q: 'How hard is a perfect 38-0?',
        a: 'Very. The Trophy Room in the game puts a perfect 38–0 at about 1 in 100,000. Shorter competitions are more realistic targets: a perfect World Cup takes eight wins.',
      },
      {
        q: 'Is my progress saved?',
        a: 'Yes. A campaign in progress is saved in your browser after every change, so you can continue later on the same device. Finished campaigns go to the Trophy Room. If you sign in, the Trophy Room and your career statistics are also kept in your account and follow you to other devices.',
      },
    ],
  },
  {
    title: 'Daily Challenge and multiplayer',
    items: [
      {
        q: 'What is the Daily Challenge?',
        a: 'One challenge a day in which every player gets the same draw: the same competition, formation, squads offered and opponents. Only your choices in the draft differ, which makes the leaderboard a fair comparison.',
      },
      {
        q: 'When does the Daily Challenge change, and how many attempts do I get?',
        a: 'A new challenge starts every day at 3am UTC, and a second one, the Extra challenge, at 15:00 UTC. Free players get one attempt at each per day and members get two.',
      },
      {
        q: 'How is the Daily Challenge leaderboard ranked?',
        a: 'By campaign points first: three per win, one per draw. Ties are broken, in order, by goal difference, wins, title, perfect campaign, better final position, fewer losses and fewer draws. You need a free account to appear on the leaderboard.',
      },
      {
        q: 'How do I play with friends?',
        a: 'Open Multiplayer and create a room. You get a code and a link to send to the group. Everyone drafts their own team and plays the same tournament live, and any empty seat becomes a CPU team. Public rooms are free for everyone. Hosting a private room is a member benefit, but the friends you invite join for free.',
      },
    ],
  },
  {
    title: 'Accounts, membership and privacy',
    items: [
      {
        q: 'How do I create an account?',
        a: 'Tap Sign in and choose Apple, Google or e-mail. With e-mail the game sends a six-digit code and there is no password to remember. The account is free.',
      },
      {
        q: 'What does a membership add?',
        a: 'No ads, two Daily Challenge attempts instead of one, five Arena attempts a day instead of three, one extra re-roll in every draft, private multiplayer rooms, more competitions to host, the Brazilian and English full seasons, the UEFA Euro in solo play, the Copa Libertadores in solo play from November 30, 2026, and a member frame and themes for your profile. Prices are shown in the game before you subscribe and depend on your country and on the payment method.',
      },
      {
        q: 'Which languages does the game support?',
        a: 'English, Portuguese and Spanish. You can change the language in the menu. The Portuguese version of the site lives at <a href="https://38zero.com.br/">38zero.com.br</a>.',
      },
      {
        q: 'How do I delete my account?',
        a: 'Open Your account in the game and choose Delete account, or follow the <a href="/account-deletion">account deletion instructions</a>. Deleting the account does not cancel an active subscription; cancel it with the store or payment provider first.',
      },
      {
        q: 'What data does 38-0 collect, and can I opt out of statistics?',
        a: 'The <a href="/privacy-policy">Privacy Policy</a> describes what is stored on your device, what an account stores, the analytics and advertising services in use and your choices, including a button that stops the usage statistics.',
      },
    ],
  },
]
