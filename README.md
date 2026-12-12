# simplaOS (hook)

Hook do Claude Code usado pela equipe de desenvolvimento da Simpla. Envia à central do simplaOS em que cada sessão está
trabalhando e devolve avisos de conflito (mesmo arquivo, mesma área, mesma intenção, risco no merge).

Instalação, uma vez por máquina, num terminal em qualquer pasta:

```
git clone https://github.com/simplaInvest/simplaos-hook.git "$HOME/simplaos"; node "$HOME/simplaos/hook/radar-entrar.mjs"
```

Depois, reinicie o Claude Code. Ele se atualiza sozinho (git pull a cada 3 horas de uso).
Só envia dados de repositórios da lista da central, e só funciona com o token pessoal de um membro da equipe.

Este repositório é gerado a partir do repositório privado do simplaOS: não edite aqui.
