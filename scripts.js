
 let chaveIA = //"digite sua chave aqui"
 
 async function cliqueNoBotao(){
    let cidade = document.querySelector(".input-cidade").value
    let caixa = document.querySelector(".caixa-media")
    let chave = "48c7ecfffdf11ac18f841307e47e32de"
    

    let endereco = `https://api.openweathermap.org/data/2.5/weather?q=${cidade}&appid=${chave}&units=metric&lang=pt_br`
        
    let respostaServidor = await fetch(endereco)
    let dadosJson = await respostaServidor.json()
    
    caixa.innerHTML = `
        <h2 class="cidade">${dadosJson.name}</h2>
        <p class="temp">${Math.floor(dadosJson.main.temp)} °C</p>
        <img class="icone" src="https://openweathermap.org/payload/api/media/file/${dadosJson.weather[0].icon}.png"></img>
        <p class="umidade">Umidade ${dadosJson.main.humidity}% </p>
        <button class="botao-ia" onclick="perdirSugestaoRoupa()">Sugestão de Roupa</button>
        <p class="resposta-ia"></p>
    `
    

}

async function detectaVoz() {
   let reconhecimento = new window.webkitSpeechRecognition()
   reconhecimento.lang = "pt-br"
   reconhecimento.start()
   
   reconhecimento.onresult = function(evento) {
    let textoTranscrito = evento.results[0][0].transcript
    document.querySelector(".input-cidade").value = textoTranscrito
    cliqueNoBotao()
   }

}

async function perdirSugestaoRoupa() {
    let temperatura = document.querySelector(".temp").textContent
    let umidade = document.querySelector(".umidade").textContent
    let cidade = document.querySelector(".cidade").textContent
    let resposta = await fetch(`https://api.groq.com/openai/v1/chat/completions`, {method: "POST",
        headers: {
            "Content-Type": "application/json",
            "Authorization": "Bearer " + chaveIA
        },
        body: JSON.stringify({
            model: "meta-llama/llama-4-scout-17b-16e-instruct",
            messages: [
                {
                    role: "user",
                    content: `
Responda em uma única linha com no máximo 10 palavras.
Formato: [emoji] roupa, [emoji] roupa, [emoji] roupa
E colocar no final exemplo: não esqueça de se hidratar e passar protetor(se tiver calor), e "se agasalhe bem" se tiver frio por exemplo


Agora:
Cidade: ${cidade}
Temperatura: ${temperatura}
Umidade: ${umidade}
`
                },
            ]
            
        })
        
    })
    let dados = await resposta.json()
    document.querySelector(".resposta-ia").innerText = dados.choices[0].message.content
}