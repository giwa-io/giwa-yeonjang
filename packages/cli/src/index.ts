import { Command } from 'commander';

import { doctorCommand } from './commands/doctor';
import { accountCommand } from './commands/account';
import { contractCommand } from './commands/contract';
import { transferCommand } from './commands/transfer';
import { txCommand } from './commands/tx';
import { balanceCommand } from './commands/balance';
import { tokenCommand } from './commands/token';
import { fundCommand } from './commands/fund';
import { dojangCommand } from './commands/dojang';
import { printError } from './lib/output';
import { CLI_VERSION } from './lib/version';

const program = new Command()
  .name('giwa')
  .description('GIWA chain CLI — manage accounts and transfer assets')
  .version(CLI_VERSION)
  .option('--json', 'Output as JSON', false);

program.addCommand(doctorCommand);
program.addCommand(accountCommand);
program.addCommand(contractCommand);
program.addCommand(transferCommand);
program.addCommand(txCommand);
program.addCommand(balanceCommand);
program.addCommand(tokenCommand);
program.addCommand(fundCommand);
program.addCommand(dojangCommand);

await program.parseAsync(process.argv).catch((err) => {
  printError(err, process.argv.includes('--json'));
  process.exit(1);
});
