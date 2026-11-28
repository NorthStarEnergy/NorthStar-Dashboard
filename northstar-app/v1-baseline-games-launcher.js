(function () {
  'use strict';
  const root = document.createElement('section');
  root.id = 'games';
  root.className = 'section';
  const stylesheet = document.createElement('link');
  stylesheet.rel = 'stylesheet';
  stylesheet.href = '/hosted-launchers.css';
  document.head.append(stylesheet);
  root.innerHTML = `
    <article class="panel" data-module-id="games-hub">
      <a class="ns-games-launch" href="https://games.northstarenergy.ca/" target="_blank" rel="noopener noreferrer">
        <img src="/icons/games-192.png" width="68" height="68" alt="">
        <div><h2>NorthStar Games</h2><p>Poker, Blackjack, Chess and Euchre</p>
          <span class="ns-games-action">Open Games <span aria-hidden="true">↗</span></span>
          <small>Opens in a new tab</small>
        </div>
      </a>
    </article>`;
  const anchor = document.querySelector('#training') || document.querySelector('main .section');
  if (!anchor) return;
  anchor.parentElement.append(root);
  const nav = document.querySelector('#sideNav');
  if (nav && !nav.querySelector('[data-tab="games"]')) {
    const button = document.createElement('button');
    button.type = 'button'; button.dataset.tab = 'games'; button.textContent = 'Games';
    nav.append(button);
  }
})();
