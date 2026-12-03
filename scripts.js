(() => {
  'use strict';

  const form = document.querySelector('#form-busca');
  if (!form) return;

  const input = document.querySelector('#input-cidade');
  const searchButton = document.querySelector('#botao-buscar');
  const voiceButton = document.querySelector('#botao-voz');
  const result = document.querySelector('#resultado');
  const message = document.querySelector('#mensagem');
  let currentWeather = null;
  let recognition = null;

  function setMessage(text, kind = '') {
    message.textContent = text;
    message.className = kind ? `mensagem ${kind}` : 'mensagem';
  }

  function setBusy(busy) {
    result.setAttribute('aria-busy', String(busy));
    searchButton.disabled = busy;
    voiceButton.disabled = busy;
  }

  function makeElement(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  async function readJson(response) {
    let data;
    try {
      data = await response.json();
    } catch {
      throw new Error('O servidor enviou uma resposta inválida. Tente novamente.');
    }
    if (!response.ok) {
      const serverMessage = typeof data?.error === 'string' ? data.error : '';
      throw new Error(serverMessage || 'Não foi possível concluir a solicitação. Tente novamente.');
    }
    return data;
  }

  function renderWeather(weather) {
    result.replaceChildren();
    const card = makeElement('div', 'cartao-clima');
    card.append(
      makeElement('h2', 'cidade', weather.city),
      makeElement('p', 'descricao-clima', weather.description),
      makeElement('p', 'temp', `${Math.round(weather.temperature)} °C`),
      makeElement('p', 'umidade', `Umidade: ${Math.round(weather.humidity)}%`)
    );
    const outfitButton = makeElement('button', 'botao-ia', 'Sugestão de roupa');
    outfitButton.type = 'button';
    outfitButton.addEventListener('click', requestOutfit);
    const outfit = makeElement('p', 'resposta-ia');
    outfit.id = 'resposta-ia';
    outfit.setAttribute('aria-live', 'polite');
    card.append(outfitButton, outfit);
    result.append(card);
  }

  async function searchWeather(city) {
    setBusy(true);
    result.replaceChildren();
    setMessage('Buscando as condições do tempo…');
    try {
      const response = await fetch(`/api/weather?city=${encodeURIComponent(city)}`, {
        headers: { Accept: 'application/json' }
      });
      const weather = await readJson(response);
      if (typeof weather.city !== 'string' || !weather.city.trim() ||
          typeof weather.description !== 'string' || !weather.description.trim() ||
          !Number.isFinite(weather.temperature) || !Number.isFinite(weather.humidity)) {
        throw new Error('Os dados do clima recebidos estão incompletos. Tente novamente.');
      }
      currentWeather = {
        city: weather.city.trim(),
        temperature: weather.temperature,
        humidity: weather.humidity,
        description: weather.description.trim()
      };
      renderWeather(currentWeather);
      setMessage(`Clima de ${currentWeather.city} atualizado.`, 'mensagem-sucesso');
    } catch (error) {
      currentWeather = null;
      const text = error instanceof TypeError
        ? 'Não foi possível conectar ao servidor. Verifique sua conexão e tente novamente.'
        : error instanceof Error ? error.message : 'Falha ao buscar o clima. Verifique sua conexão e tente novamente.';
      setMessage(text, 'mensagem-erro');
    } finally {
      setBusy(false);
    }
  }

  async function requestOutfit() {
    if (!currentWeather) return;
    const button = result.querySelector('.botao-ia');
    const output = result.querySelector('#resposta-ia');
    button.disabled = true;
    output.textContent = 'Preparando uma sugestão…';
    try {
      const response = await fetch('/api/outfit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          city: currentWeather.city,
          temperature: currentWeather.temperature,
          humidity: currentWeather.humidity
        })
      });
      const data = await readJson(response);
      if (typeof data.suggestion !== 'string' || !data.suggestion.trim()) {
        throw new Error('A sugestão recebida está vazia. Tente novamente.');
      }
      output.textContent = data.suggestion.trim();
    } catch (error) {
      output.textContent = error instanceof TypeError
        ? 'Não foi possível conectar ao servidor. Verifique sua conexão e tente novamente.'
        : error instanceof Error ? error.message : 'Não foi possível gerar a sugestão. Tente novamente.';
    } finally {
      button.disabled = false;
    }
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const city = input.value.trim();
    if (!city) {
      setMessage('Digite o nome de uma cidade para continuar.', 'mensagem-erro');
      input.focus();
      return;
    }
    searchWeather(city);
  });

  voiceButton.addEventListener('click', () => {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      setMessage('A busca por voz não é compatível com este navegador. Digite a cidade.', 'mensagem-erro');
      return;
    }
    try {
      recognition = new SpeechRecognition();
      recognition.lang = 'pt-BR';
      recognition.interimResults = false;
      recognition.maxAlternatives = 1;
      voiceButton.disabled = true;
      setMessage('Ouvindo… permita o acesso ao microfone quando solicitado.');
      recognition.onresult = (event) => {
        const transcript = event.results?.[0]?.[0]?.transcript;
        if (typeof transcript !== 'string' || !transcript.trim()) {
          setMessage('Não consegui identificar a cidade. Tente novamente ou digite o nome.', 'mensagem-erro');
          return;
        }
        input.value = transcript.trim();
        form.requestSubmit();
      };
      recognition.onerror = (event) => {
        const errors = {
          'not-allowed': 'Acesso ao microfone negado. Libere a permissão ou digite a cidade.',
          'service-not-allowed': 'O navegador bloqueou o microfone. Digite a cidade.',
          'audio-capture': 'Não foi possível acessar um microfone. Digite a cidade.',
          'no-speech': 'Nenhuma fala foi detectada. Tente novamente ou digite a cidade.',
          'network': 'Falha na busca por voz. Verifique a conexão ou digite a cidade.'
        };
        setMessage(errors[event.error] || 'Não foi possível usar a busca por voz. Digite a cidade.', 'mensagem-erro');
        voiceButton.disabled = result.getAttribute('aria-busy') === 'true';
      };
      recognition.onend = () => {
        voiceButton.disabled = result.getAttribute('aria-busy') === 'true';
      };
      recognition.start();
    } catch {
      voiceButton.disabled = false;
      setMessage('Não foi possível iniciar o microfone. Verifique a permissão ou digite a cidade.', 'mensagem-erro');
    }
  });
})();
